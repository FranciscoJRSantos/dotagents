import datetime as dt
import importlib.util
import json
import sqlite3
import subprocess
from pathlib import Path

import pytest

SPEC = importlib.util.spec_from_file_location(
    "reflect_collect", Path(__file__).parent.parent / "skills/reflect/collect.py"
)
collect = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(collect)

NOW_MS = int(dt.datetime(2026, 12, 17, tzinfo=dt.timezone.utc).timestamp() * 1000)


def make_db(path):
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        create table project (id text, worktree text, name text);
        create table session_v2 (id text, project_id text, parent_id text, title text,
            idle_outcome text, cost real, time_updated integer);
        create table session_message (session_id text, type text, time_created integer, data text);
        create table session_part (session_id text, type text, time_created integer, data text);
        """
    )
    conn.executemany(
        "insert into project values (?,?,?)",
        [("p1", "/home/u/AIH", "AIH"), ("p2", "/home/u/dotme", None)],
    )
    conn.executemany(
        "insert into session_v2 values (?,?,?,?,?,?,?)",
        [
            ("s1", "p1", None, "Ticket work", "failed", 1.5, NOW_MS),
            ("s2", "p1", "s1", "child", "succeeded", 0.5, NOW_MS),
            ("s3", "p2", None, "Harness", "succeeded", 0.0, NOW_MS),
            ("old", "p2", None, "Old", "succeeded", 9.0, NOW_MS - 30 * 86400000),
        ],
    )
    msgs = [
        ("s1", "user", NOW_MS, {"text": "No, run the checks first"}),
        ("s1", "user", NOW_MS, {"text": "Go"}),
        (
            "s2",
            "user",
            NOW_MS,
            {"text": "You are a subagent spawned by another session. no"},
        ),
        ("s3", "user", NOW_MS, {"text": "Don't touch the live config"}),
    ]
    conn.executemany(
        "insert into session_message values (?,?,?,?)",
        [(s, t, ms, json.dumps(d)) for s, t, ms, d in msgs],
    )
    parts = [
        {"name": "skill", "state": {"status": "completed", "input": {"id": "build"}}},
        {"name": "skill", "state": {"status": "completed", "input": {"id": "build"}}},
        {"name": "shell", "state": {"status": "error", "input": {}}},
        {"name": "execute", "state": {"input": {"code": "await tools.toggl.list({})"}}},
    ]
    conn.executemany(
        "insert into session_part values ('s1', 'tool', ?, ?)",
        [(NOW_MS, json.dumps(p)) for p in parts],
    )
    conn.commit()
    conn.close()


def test_session_facts_spans_projects_and_flags_corrections(tmp_path):
    db = tmp_path / "opencode.db"
    make_db(db)
    cutoff = dt.datetime.fromtimestamp(NOW_MS / 1000, dt.timezone.utc) - dt.timedelta(
        days=7
    )

    facts = collect.session_facts(db, cutoff)

    by_project = {row[0]: row for row in facts["projects"]}
    assert by_project["AIH"][1:5] == (2, 1, 1, 1)
    assert (
        by_project["/home/u/dotme"][1] == 1
    )  # the 30-day-old session is out of window
    assert facts["skills"] == [("build", 2)]
    assert facts["tool_errors"] == [("shell", 1)]
    assert [c[3] for c in facts["corrections"]] == [
        "No, run the checks first",
        "Don't touch the live config",
    ]


def test_session_facts_without_db_returns_none(tmp_path):
    assert (
        collect.session_facts(tmp_path / "missing.db", dt.datetime.now(dt.timezone.utc))
        is None
    )


def test_usage_counts_sessions_per_skill_and_server_including_typed_names(tmp_path):
    db = tmp_path / "opencode.db"
    make_db(db)
    conn = sqlite3.connect(db)
    text = json.dumps({"text": "@ship it, see `@review`"})
    conn.execute("insert into session_message values ('s3', 'user', ?, ?)", (NOW_MS, text))
    # Older sessions keep their tool calls inside the assistant message.
    old = {"content": [{"type": "tool", "name": "wandb_query", "state": {"input": {}}}]}
    conn.execute("insert into session_message values ('s2', 'assistant', ?, ?)", (NOW_MS, json.dumps(old)))
    conn.commit()
    conn.close()
    cutoff = dt.datetime.fromtimestamp(NOW_MS / 1000, dt.timezone.utc) - dt.timedelta(days=7)

    got = collect.usage(db, cutoff, ["build", "ship", "review"], ["toggl", "slack", "wandb"])

    # Two calls in one session count once; a name quoted in backticks is not a use.
    assert got == {
        ("skill", "build"): 1,
        ("skill", "ship"): 1,
        ("skill", "review"): 0,
        ("mcp", "toggl"): 1,
        ("mcp", "slack"): 0,
        ("mcp", "wandb"): 1,
    }


def test_learned_rules_reads_only_the_learned_section_and_linked_files_once(tmp_path):
    a = tmp_path / "a" / "conventions.md"
    a.parent.mkdir()
    a.write_text("## Style\n- not learned\n## Learned (unreviewed)\n- Always X\n## Other\n- no\n")
    (tmp_path / "b").mkdir()
    (tmp_path / "b" / "conventions.md").symlink_to(a)
    assert collect.learned_rules([f"{tmp_path}/*/conventions.md"]) == {str(a): ["Always X"]}


@pytest.mark.parametrize("day, runs", [("5", True), ("12", False)])
def test_runner_only_runs_in_the_first_week_of_the_month(tmp_path, day, runs):
    (tmp_path / "dotme").mkdir()
    for name, body in (("date", f"echo {day}"), ("opencode", "echo STARTED")):
        (tmp_path / name).write_text(f"#!/bin/sh\n{body}\n")
        (tmp_path / name).chmod(0o755)
    script = Path(__file__).parent.parent / "skills/reflect/run.sh"
    env = {"HOME": str(tmp_path), "PATH": f"{tmp_path}:/usr/bin:/bin"}
    out = subprocess.run([str(script)], env=env, capture_output=True, text=True)
    assert out.returncode == 0 and ("STARTED" in out.stdout) is runs


def test_print_sessions_renders_markdown_tables(capsys):
    facts = {
        "projects": [("AIH", 2, 1, 1, 1, 2.5)],
        "skills": [("build", 2)],
        "tool_errors": [],
        "prompts": 1,
        "corrections": [],
    }

    collect.print_sessions(facts)

    out = capsys.readouterr().out
    assert "## Sessions (all projects)" in out
    assert (
        "| Project | Sessions | Top-level | Subagent | Failed/interrupted | Cost |"
        in out
    )
    assert "## Skill use" in out
