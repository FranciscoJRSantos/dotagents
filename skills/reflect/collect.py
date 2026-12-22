#!/usr/bin/env python3
"""Collect read-only facts for @reflect: corrections the user typed, learned rules, and
what is installed but unused, across every OpenCode project.

Usage: python3 -I collect.py [--days N] [--unused-days N] [--repo PATH]

Prints Markdown to stdout; writes nothing. The skill writes the note.
"""

import argparse
import datetime as dt
import json
import os
import re
import sqlite3
import subprocess
import sys
from pathlib import Path

OPENCODE_DB = "~/.local/share/opencode/opencode.db"

RULE_FILES = (
    "~/.agents/conventions.md",
    "~/dotme/.agents/conventions.md",
    "~/dotme/*/.agents/conventions.md",
    "~/Documents/projects/*/.agents/conventions.md",
    "~/Documents/projects/*/*/.agents/conventions.md",
)


CORRECTION = re.compile(
    r"^\s*(no\b|nope|don'?t|do not|stop|wrong|that'?s not|not what|why did you|"
    r"you (didn'?t|forgot|missed|should)|i said|again\b|undo|revert)",
    re.I,
)
SUBAGENT_PROMPT = "You are a subagent spawned by another session"


def session_facts(db_path, cutoff):
    """Per-project session activity, skill use, tool errors and correction-shaped
    prompts across every OpenCode project, read-only. Returns None without a DB."""
    path = Path(db_path).expanduser()
    if not path.exists():
        return None
    since = int(cutoff.timestamp() * 1000)
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        projects = conn.execute(
            """
            select coalesce(p.name, p.worktree), count(*),
                   sum(s.parent_id is null), sum(s.parent_id is not null),
                   sum(s.idle_outcome in ('failed', 'interrupted')), round(sum(s.cost), 2)
            from session_v2 s join project p on p.id = s.project_id
            where s.time_updated >= ?
            group by 1 order by 2 desc
            """,
            (since,),
        ).fetchall()
        skills = conn.execute(
            """
            select json_extract(data, '$.state.input.id'), count(*)
            from session_part
            where type = 'tool' and json_extract(data, '$.name') = 'skill'
              and time_created >= ?
            group by 1 order by 2 desc
            """,
            (since,),
        ).fetchall()
        tool_errors = conn.execute(
            """
            select json_extract(data, '$.name'), count(*)
            from session_part
            where type = 'tool' and json_extract(data, '$.state.status') = 'error'
              and time_created >= ?
            group by 1 order by 2 desc
            """,
            (since,),
        ).fetchall()
        prompts = conn.execute(
            """
            select m.time_created, coalesce(p.name, p.worktree), s.title,
                   json_extract(m.data, '$.text')
            from session_message m
            join session_v2 s on s.id = m.session_id
            join project p on p.id = s.project_id
            where m.type = 'user' and s.parent_id is null and m.time_created >= ?
            order by m.time_created
            """,
            (since,),
        ).fetchall()
    finally:
        conn.close()
    corrections = [
        (dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc), proj, title, text)
        for ms, proj, title, text in prompts
        if text and not text.startswith(SUBAGENT_PROMPT) and CORRECTION.search(text)
    ]
    return {
        "projects": projects,
        "skills": skills,
        "tool_errors": tool_errors,
        "prompts": len(prompts),
        "corrections": corrections,
    }


def print_sessions(facts):
    print("## Sessions (all projects)")
    if facts is None:
        print("- OpenCode DB not found")
        print("")
        return
    print("| Project | Sessions | Top-level | Subagent | Failed/interrupted | Cost |")
    print("|---|---|---|---|---|---|")
    for name, total, top, sub, bad, cost in facts["projects"][:15]:
        print(
            f"| {os.path.basename(str(name))} | {total} | {top} | {sub} | {bad} | {cost} |"
        )
    print("")
    print("## Skill use")
    print("- " + (", ".join(f"{s} {n}" for s, n in facts["skills"]) or "none"))
    print("")
    print("## Tool errors")
    print(
        "- " + (", ".join(f"{t} {n}" for t, n in facts["tool_errors"][:15]) or "none")
    )
    print("")
    corrections = facts["corrections"]
    print(
        f"## Correction-shaped prompts ({len(corrections)} of {facts['prompts']} human prompts)"
    )
    if not corrections:
        print("- none")
    for when, proj, title, text in corrections[-60:]:
        line = " ".join(text.split())[:160]
        print(
            f'- {when.strftime("%Y-%m-%d")} {os.path.basename(str(proj))} "{title}": {line}'
        )
    print("")


def learned_rules(patterns=RULE_FILES):
    """{file: [rule, ...]} from each `## Learned` section; linked copies count once."""
    found, seen = {}, set()
    for pattern in patterns:
        path = Path(pattern).expanduser()
        base = Path(path.anchor)
        for f in sorted(base.glob(str(path.relative_to(base)))):
            real = f.resolve()
            if real in seen:
                continue
            seen.add(real)
            rules, inside = [], False
            for line in real.read_text(errors="replace").splitlines():
                if line.startswith("## "):
                    inside = line.startswith("## Learned")
                elif inside and line.startswith("- "):
                    rules.append(line[2:].strip())
            if rules:
                found[str(f)] = rules
    return found


def usage(db_path, cutoff, skills, servers):
    """Sessions that used each skill (tool call or a typed @name) and each MCP server."""
    path = Path(db_path).expanduser()
    if not path.exists():
        return None
    since = int(cutoff.timestamp() * 1000)
    used = {("skill", s): set() for s in skills} | {("mcp", s): set() for s in servers}
    typed = re.compile(r"(?<![\w`])[@/]([a-z][a-z-]+)\b")
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        # Newer tool calls are rows of their own; older ones sit inside the assistant message.
        calls = conn.execute(
            """
            select session_id, json_extract(data, '$.name'), json_extract(data, '$.state.input')
            from session_part where type = 'tool' and time_created >= ?
            union all
            select m.session_id, json_extract(c.value, '$.name'), json_extract(c.value, '$.state.input')
            from session_message m, json_each(m.data, '$.content') c
            where m.type = 'assistant' and m.time_created >= ?
              and json_extract(c.value, '$.type') = 'tool'
            """,
            (since, since),
        )
        for sid, name, data in calls:
            name, data = name or "", data or ""
            if name == "skill":
                try:
                    used.get(("skill", json.loads(data).get("id")), set()).add(sid)
                except ValueError:
                    pass
            for s in servers:
                if name.startswith(f"{s}_") or (
                    name.endswith("execute")
                    and re.search(rf"tools(\.{re.escape(s)}\b|\[\\*[\"']{re.escape(s)}\\*[\"'])", data)
                ):
                    used["mcp", s].add(sid)
        for sid, text in conn.execute(
            """
            select m.session_id, json_extract(m.data, '$.text')
            from session_message m join session_v2 s on s.id = m.session_id
            where m.type = 'user' and s.parent_id is null and m.time_created >= ?
            """,
            (since,),
        ):
            for s in typed.findall((text or "")[:400]):
                used.get(("skill", s), set()).add(sid)
    finally:
        conn.close()
    return {key: len(sids) for key, sids in used.items()}


def find_repo(start):
    for parent in [start, *start.parents]:
        if (
            (parent / "skills").is_dir()
            and (parent / "agents").is_dir()
            and (parent / "global").is_dir()
        ):
            return parent
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=31)
    ap.add_argument("--unused-days", type=int, default=90)
    ap.add_argument("--repo", default=None)
    ap.add_argument("--print-repo", action="store_true")
    args = ap.parse_args()

    repo = Path(args.repo).expanduser().resolve() if args.repo else find_repo(Path(__file__).resolve())
    if repo is None:
        print("collect.py: harness repo not found from skill path; pass --repo", file=sys.stderr)
        return 2
    if args.print_repo:
        print(repo)
        return 0
    now = dt.datetime.now(dt.timezone.utc)

    print(f"# Reflect collect {now:%Y-%m-%d} (window {args.days} days)")
    print(f"Repo: {repo}")
    print("")
    print_sessions(session_facts(OPENCODE_DB, now - dt.timedelta(days=args.days)))

    rules = learned_rules()
    print(f"## Learned rules ({sum(map(len, rules.values()))} in {len(rules)} files)")
    for path, lines in rules.items():
        print(f"### {path}")
        for line in lines:
            print(f"- {line[:200]}")
    print("")

    config = Path("~/.config/opencode/opencode.json").expanduser()
    try:
        servers = sorted(json.loads(config.read_text()).get("mcp", {}).get("servers", {}))
    except (OSError, ValueError):
        servers = []
    skills = sorted(p.parent.name for p in (repo / "skills").glob("*/SKILL.md"))
    counts = usage(OPENCODE_DB, now - dt.timedelta(days=args.unused_days), skills, servers)
    print(f"## Sessions using each skill and MCP server (last {args.unused_days} days)")
    if counts is None:
        print("- OpenCode DB not found")
    for (kind, name), n in sorted((counts or {}).items(), key=lambda kv: kv[1]):
        print(f"- {kind} {name}: {n}")
    print("")

    print("## Harness commits")
    log = subprocess.run(
        ["git", "-C", str(repo), "log", f"--since={args.days} days ago", "--pretty=- %h %ad %s", "--date=short", "-n", "30"],
        capture_output=True,
        text=True,
    )
    print(log.stdout.strip() or "- none")
    return 0


if __name__ == "__main__":
    sys.exit(main())
