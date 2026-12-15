#!/usr/bin/env python3
"""Compare OpenCode sessions between eval arms, read-only from opencode.db.

Copied from graphify-eval (tracked here so it survives archiving).

Usage: measure.py A=/path/to/worktree-a B=/path/to/worktree-b [--since YYYY-MM-DD] [--tsv] [--dump DIR]

--dump writes each session's final answer to DIR/<random id>.md and the id → arm/task
key to DIR/.key.tsv, so answers can be scored before you know which arm wrote them.

A session belongs to an arm by its working directory. Subagent sessions are
folded into their root. The task ID is the leading `T<n>` of the first prompt.
"""

import json
import random
import re
import secrets
import sqlite3
import statistics
import sys
from datetime import datetime
from pathlib import Path

DB = Path.home() / ".local/share/opencode/opencode.db"
SEARCH_TOOLS = {"read", "grep", "glob"}
SHELL_READERS = {
    "grep",
    "rg",
    "cat",
    "sed",
    "head",
    "tail",
    "find",
    "fd",
    "ls",
    "awk",
    "wc",
    "nl",
}


def shell_reads(command):
    """True if any segment of a shell command starts with a file reader or search tool."""
    for seg in re.split(r"&&|\|\||[;|\n]", command or ""):
        words = seg.strip().split()
        if words and words[0] in SHELL_READERS:
            return True
    return False


def load(con, directory, since_ms):
    """Session-v2 schema (session_v2 / session_message / session_part)."""
    roots = con.execute(
        "select id, time_created from session_v2 where parent_id is null and directory = ? and time_created >= ?"
        " order by time_created",
        (directory, since_ms),
    ).fetchall()
    rows = []
    for root_id, created in roots:
        tree, frontier = [root_id], [root_id]
        while frontier:
            marks = ",".join("?" * len(frontier))
            frontier = [
                r[0]
                for r in con.execute(
                    f"select id from session_v2 where parent_id in ({marks})", frontier
                )
            ]
            tree += frontier
        marks = ",".join("?" * len(tree))
        r = {
            "session": root_id,
            "task": "?",
            "tokens_in": 0,
            "tokens_out": 0,
            "cache_read": 0,
            "cache_write": 0,
            "cost": 0.0,
            "peak_ctx": 0,
            "search": 0,
            "bash": 0,
            "graphify": 0,
            "other_tools": 0,
            "subagents": len(tree) - 1,
        }
        last = created
        for kind, data, updated in con.execute(
            f"select type, data, time_updated from session_message where session_id in ({marks})",
            tree,
        ):
            last = max(last, updated)
            if kind != "assistant":
                continue
            m = json.loads(data)
            t = m.get("tokens") or {}
            cache = t.get("cache") or {}
            r["tokens_in"] += t.get("input", 0)
            r["tokens_out"] += t.get("output", 0) + t.get("reasoning", 0)
            r["cache_read"] += cache.get("read", 0)
            r["cache_write"] += cache.get("write", 0)
            r["cost"] += m.get("cost") or 0
            r["peak_ctx"] = max(
                r["peak_ctx"],
                t.get("input", 0) + cache.get("read", 0) + cache.get("write", 0),
            )
        for data, updated in con.execute(
            f"select data, time_updated from session_part where session_id in ({marks}) and type = 'tool'",
            tree,
        ):
            last = max(last, updated)
            p = json.loads(data)
            name = p.get("name", "")
            args = (p.get("state") or {}).get("input") or {}
            if "graphify" in name or (
                name == "execute" and "graphify" in str(args.get("code", ""))
            ):
                r["graphify"] += 1
            elif name in SEARCH_TOOLS or (
                name in ("shell", "bash") and shell_reads(args.get("command"))
            ):
                r["search"] += 1
            elif name in ("shell", "bash"):
                r["bash"] += 1
            else:
                r["other_tools"] += 1
        first = con.execute(
            "select data from session_message where session_id = ? and type = 'user' order by seq limit 1",
            (root_id,),
        ).fetchone()
        if first:
            match = re.match(r"\s*(T\d+)", json.loads(first[0]).get("text", ""))
            r["task"] = match.group(1) if match else "?"
        final = con.execute(
            "select data from session_part where session_id = ? and type = 'text' order by time_created desc limit 1",
            (root_id,),
        ).fetchone()
        r["answer"] = json.loads(final[0]).get("text", "") if final else ""
        r["total_in"] = r["tokens_in"] + r["cache_read"] + r["cache_write"]
        r["minutes"] = round((last - created) / 60000, 1)
        r["cost"] = round(r["cost"], 4)
        if (
            r["task"] != "?"
        ):  # probes and ad-hoc sessions in the worktree aren't eval runs
            rows.append(r)
    return rows


COLS = [
    "task",
    "total_in",
    "tokens_in",
    "cache_read",
    "cache_write",
    "tokens_out",
    "peak_ctx",
    "cost",
    "search",
    "bash",
    "graphify",
    "other_tools",
    "subagents",
    "minutes",
    "session",
]
NUMERIC = COLS[1:-1]


def main(argv):
    arms, since, tsv, dump = {}, "1970-01-01", "--tsv" in argv, None
    it = iter(a for a in argv if a != "--tsv")
    for a in it:
        if a == "--since":
            since = next(it)
        elif a == "--dump":
            dump = Path(next(it))
        elif "=" in a:
            name, path = a.split("=", 1)
            arms[name] = str(Path(path).expanduser().resolve())
    if not arms:
        sys.exit(__doc__)
    since_ms = int(datetime.fromisoformat(since).timestamp() * 1000)
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    sep = "\t" if tsv else " | "
    medians, answers = {}, []
    for name, directory in arms.items():
        rows = load(con, directory, since_ms)
        answers += [(name, r) for r in rows]
        print(f"\n## Arm {name}: {directory} ({len(rows)} sessions)")
        print(sep.join(["arm"] + COLS))
        for r in sorted(rows, key=lambda r: r["task"]):
            print(sep.join([name] + [str(r[c]) for c in COLS]))
        if rows:
            medians[name] = {c: statistics.median(r[c] for r in rows) for c in NUMERIC}
            medians[name]["tasks"] = {r["task"]: r for r in rows}
    if len(medians) >= 2:
        print("\n## Medians per arm")
        print(sep.join(["arm"] + NUMERIC))
        for name, m in medians.items():
            print(sep.join([name] + [str(round(m[c], 2)) for c in NUMERIC]))
        a, b = list(medians)[:2]
        shared = sorted(set(medians[a]["tasks"]) & set(medians[b]["tasks"]) - {"?"})
        if shared:
            print(
                f"\n## Paired, {a} vs {b} (tasks: {', '.join(shared)}): median of per-task ratios {a}/{b}"
            )
            for c in [
                "total_in",
                "tokens_in",
                "cache_read",
                "tokens_out",
                "peak_ctx",
                "cost",
                "search",
                "minutes",
            ]:
                ratios = [
                    medians[a]["tasks"][t][c] / medians[b]["tasks"][t][c]
                    for t in shared
                    if medians[b]["tasks"][t][c]
                ]
                if ratios:
                    print(f"{c}: {statistics.median(ratios):.2f}x  (n={len(ratios)})")
    if dump:
        dump.mkdir(parents=True, exist_ok=True)
        random.shuffle(answers)
        key = []
        for name, r in answers:
            aid = secrets.token_hex(3)
            (dump / f"{r['task']}-{aid}.md").write_text(r["answer"])
            key.append(f"{aid}\t{name}\t{r['task']}\t{r['session']}")
        (dump / ".key.tsv").write_text("\n".join(key) + "\n")
        print(
            f"\nDumped {len(answers)} answers to {dump} (key in .key.tsv; score before opening it)"
        )


if __name__ == "__main__":
    main(sys.argv[1:])
