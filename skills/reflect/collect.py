#!/usr/bin/env python3
"""Collect read-only facts for @reflect: memory stores, sessions across every OpenCode
project, auto-dream runs, harness git activity.

Usage: python3 -I collect.py [--days N] [--repo PATH]

Prints Markdown to stdout; writes nothing. The skill pipes it through md2org.
"""

import argparse
import datetime as dt
import glob
import json
import os
import re
import sqlite3
import subprocess
import sys
from pathlib import Path

OPENCODE_DB = "~/.local/share/opencode/opencode.db"

STATUS_WORDS = re.compile(
    r"\b(complete[ds]?|implemented|merged|cleared|done|status log)\b", re.I
)
HARNESS_TYPES = {"feedback", "user"}
INDEX_LINK = re.compile(r"\(([^)]+\.md)\)")


def frontmatter(text):
    if not text.startswith("---"):
        return {}
    end = text.find("\n---", 3)
    if end < 0:
        return {}
    meta = {}
    for line in text[3:end].splitlines():
        m = re.match(r"\s*(name|description|type):\s*(.*)", line)
        if m and m.group(1) not in meta:
            meta[m.group(1)] = m.group(2).strip().strip('"').strip("'")
    return meta


def load_store(store_dir):
    mem_dir = Path(store_dir)
    entries = []
    for f in sorted(mem_dir.glob("*.md")):
        if f.name == "MEMORY.md":
            continue
        text = f.read_text(errors="replace")
        meta = frontmatter(text)
        stat = f.stat()
        entries.append(
            {
                "path": f,
                "name": f.name,
                "mtime": dt.datetime.fromtimestamp(stat.st_mtime, dt.timezone.utc),
                "lines": text.count("\n") + 1,
                "meta": meta,
                "text": text,
            }
        )
    return entries


def dream_state(state_dir):
    p = Path(state_dir) / "extraction-state.json"
    if not p.exists():
        return None
    try:
        data = json.loads(p.read_text())
    except ValueError:
        return None
    dream = data.get("autodream") or {}
    last = dream.get("lastConsolidatedAt") or 0
    return {
        "last": dt.datetime.fromtimestamp(last / 1000, dt.timezone.utc)
        if last
        else None,
        "sessions": len(dream.get("sessionsSince") or []),
        "total_sessions": len(data.get("sessions") or {}),
    }


def scan_logs(log_root, cutoff):
    runs, problems = [], []
    for log in sorted(glob.glob(os.path.join(log_root, "*", "opencode-memory.log"))):
        store = os.path.basename(os.path.dirname(log))
        with open(log, errors="replace") as handle:
            for line in handle:
                stamp = line[:10]
                try:
                    when = dt.datetime.fromisoformat(stamp).replace(
                        tzinfo=dt.timezone.utc
                    )
                except ValueError:
                    continue
                if when < cutoff:
                    continue
                if "Auto-dream" in line:
                    runs.append((stamp, store, line.strip()[:220]))
                elif "ERROR" in line or "WARN" in line:
                    problems.append((stamp, store, line.strip()[:220]))
    return runs, problems


def cap(items, limit, fmt):
    lines = [fmt(x) for x in items[:limit]]
    if len(items) > limit:
        lines.append(f"- ... and {len(items) - limit} more")
    return lines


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
    for when, proj, title, text in corrections[-25:]:
        line = " ".join(text.split())[:160]
        print(
            f'- {when.strftime("%Y-%m-%d")} {os.path.basename(str(proj))} "{title}": {line}'
        )
    print("")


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
    ap.add_argument("--days", type=int, default=7)
    ap.add_argument("--repo", default=None)
    ap.add_argument("--print-repo", action="store_true")
    args = ap.parse_args()

    here = Path(__file__).resolve()
    repo = Path(args.repo).expanduser().resolve() if args.repo else find_repo(here)
    if repo is None:
        print(
            "collect.py: harness repo not found from skill path; pass --repo",
            file=sys.stderr,
        )
        return 2
    if args.print_repo:
        print(repo)
        return 0
    claude = Path(os.environ.get("CLAUDE_CONFIG_DIR", "~/.claude")).expanduser()
    projects = claude / "projects"
    state_root = claude / "opencode-memory"
    now = dt.datetime.now(dt.timezone.utc)
    cutoff = now - dt.timedelta(days=args.days)
    today = now.strftime("%Y-%m-%d")

    stores = {}
    for mem_dir in sorted(projects.glob("*/memory")):
        key = mem_dir.parent.name
        entries = load_store(mem_dir)
        stores[key] = {"entries": entries, "state": dream_state(state_root / key)}

    print(f"# Reflect collect {today} (window {args.days} days)")
    print(f"Repo: {repo}")
    print(f"Memories: {projects}/<store>/memory/<file>")
    print(f"Logs: {state_root}/<store>/opencode-memory.log")
    print("")

    print("## Stores")
    ranked = sorted(stores.items(), key=lambda kv: (-len(kv[1]["entries"]), kv[0]))
    print(
        "| Store | Memories | Last change | Dream last | Sessions since dream | Sessions tracked |"
    )
    print("|---|---|---|---|---|---|")
    for key, store in ranked[:12]:
        entries = store["entries"]
        last_change = max((e["mtime"] for e in entries), default=None)
        state = store["state"]
        dream = (
            state["last"].strftime("%Y-%m-%d") if state and state["last"] else "never"
        )
        print(
            "| {} | {} | {} | {} | {} | {} |".format(
                key,
                len(entries),
                last_change.strftime("%Y-%m-%d") if last_change else "-",
                dream,
                state["sessions"] if state else "-",
                state["total_sessions"] if state else "-",
            )
        )
    rest = ranked[12:]
    if rest:
        print(
            f"- {len(rest)} more stores with {sum(len(s['entries']) for _, s in rest)} memories"
        )
    total = sum(len(s["entries"]) for s in stores.values())
    print(f"Total: {total} memories across {len(stores)} stores")
    print("")

    print("## Recent memories")
    recent = []
    for key, store in stores.items():
        harness_store = key.endswith("-dotagents")
        for e in store["entries"]:
            if e["mtime"] < cutoff:
                continue
            if harness_store or e["meta"].get("type") in HARNESS_TYPES:
                recent.append((e["mtime"], key, e))
    recent.sort(key=lambda r: r[0], reverse=True)
    if not recent:
        print("- none")
    for when, key, e in recent[:40]:
        meta = e["meta"]
        kind = meta.get("type", "?")
        desc = meta.get("description", "(no frontmatter description)")
        print(f"- {when.strftime('%Y-%m-%d')} {key}/{e['name']} [{kind}] {desc[:120]}")
    if len(recent) > 40:
        print(f"- ... and {len(recent) - 40} more")
    print("")

    print("## Hygiene candidates")
    for key, store in stores.items():
        entries = store["entries"]
        mem_dir = projects / key / "memory"
        index = mem_dir / "MEMORY.md"
        idx_text = index.read_text(errors="replace") if index.exists() else ""
        listed = set(INDEX_LINK.findall(idx_text))
        files = {e["name"] for e in entries}
        unindexed = sorted(files - listed)
        orphans = sorted(name for name in listed if name not in files)
        oversized = sorted(
            (e for e in entries if e["lines"] > 40), key=lambda e: -e["lines"]
        )
        no_meta = [
            e["name"]
            for e in entries
            if not e["meta"].get("description") or not e["meta"].get("type")
        ]
        status_shaped = [
            e["name"]
            for e in entries
            if STATUS_WORDS.search(e["meta"].get("description", ""))
        ]
        idx_lines = len(idx_text.splitlines())
        issues = []
        if idx_lines > 200:
            issues.append(
                f"MEMORY.md has {idx_lines} lines (>200, tail truncated by harness)"
            )
        if unindexed:
            issues.append(f"{len(unindexed)} unindexed: " + ", ".join(unindexed[:5]))
        if orphans:
            issues.append(
                f"{len(orphans)} orphan index links: " + ", ".join(orphans[:5])
            )
        if oversized:
            issues.append(
                f"{len(oversized)} oversized (>40 lines): "
                + ", ".join(f"{e['name']}({e['lines']})" for e in oversized[:5])
            )
        if no_meta:
            issues.append(
                f"{len(no_meta)} missing frontmatter description/type: "
                + ", ".join(no_meta[:5])
            )
        if status_shaped:
            issues.append(
                f"{len(status_shaped)} status-shaped descriptions: "
                + ", ".join(status_shaped[:5])
            )
        if issues:
            print(f"- {key}: " + "; ".join(issues))
    print("")

    print_sessions(session_facts(OPENCODE_DB, cutoff))

    print("## Dreams")
    runs, problems = scan_logs(state_root, cutoff)
    runs.sort(key=lambda r: r[0])
    problems.sort(key=lambda r: r[0])
    if not runs:
        print("- no auto-dream runs in window")
    for stamp, store, line in runs[-20:]:
        print(f"- {stamp} {store}: {line[24:]}")
    print("")
    print("## Plugin warnings/errors")
    if not problems:
        print("- none")
    for stamp, store, line in problems[-20:]:
        print(f"- {stamp} {store}: {line[24:]}")

    print("")
    print("## Harness activity")
    if (repo / ".git").exists():
        try:
            out = subprocess.run(
                [
                    "git",
                    "-C",
                    str(repo),
                    "log",
                    f"--since={args.days} days ago",
                    "--pretty=format:- %h %ad %s",
                    "--date=short",
                    "-n",
                    "30",
                ],
                capture_output=True,
                text=True,
                check=True,
            ).stdout.strip()
            print(out or "- no commits in window")
        except (subprocess.CalledProcessError, FileNotFoundError) as exc:
            print(f"- git log failed: {exc}")
    else:
        print(f"- {repo} is not a git repo")
    surfaces = [repo / "skills", repo / "agents", repo / "global" / "AGENTS.md"]
    print("- Harness surfaces: " + ", ".join(str(p) for p in surfaces if p.exists()))
    cfg = Path("~/.config/opencode/opencode.json").expanduser()
    print(f"- OpenCode config: {cfg}" if cfg.exists() else "- OpenCode config: missing")
    print("")
    print("## Collection notes")
    missing = [str(p) for p in (projects, state_root) if not p.exists()]
    print("- missing: " + ", ".join(missing) if missing else "- all sources present")


if __name__ == "__main__":
    sys.exit(main())
