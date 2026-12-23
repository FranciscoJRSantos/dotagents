"""bin/thread: which sessions get archived, and the naming rule shared with the plugin."""

import importlib.util
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
from importlib.machinery import SourceFileLoader
from pathlib import Path

import pytest

ROOT = Path(__file__).parent.parent
HOUR = 3_600_000


@pytest.fixture
def opencode(tmp_path):
    """A session database and an `opencode` that logs PATCH calls. ses_child is running."""
    db = tmp_path / "opencode.db"
    now = int(time.time() * 1000)
    with sqlite3.connect(db) as con:
        con.execute("create table session_v2 (id, title, parent_id, time_created, time_archived)")
        con.execute("create table session_message (session_id, type, time_created)")
        for sid, title, parent, idle, archived in [
            ("ses_me", "PROJ-101: build", None, 90, None),
            ("ses_plan", "Epic proj-101 plan", None, 60, None),
            ("ses_fresh", "PROJ-101: review", None, 1, None),
            ("ses_parent", "PROJ-102: build", None, 80, None),
            ("ses_child", "PROJ-101: slice", "ses_parent", 80, None),
            ("ses_gone", "PROJ-101: spec", None, 99, now),
        ]:
            con.execute("insert into session_v2 values (?,?,?,?,?)", (sid, title, parent, now - 200 * HOUR, archived))
            con.execute("insert into session_message values (?, 'user', ?)", (sid, now - idle * HOUR))
            # an old session whose agent is still writing has had no word from the user
            con.execute("insert into session_message values (?, 'assistant', ?)", (sid, now))
    log = tmp_path / "log"
    log.touch()
    stub = tmp_path / "opencode"
    stub.write_text(f'#!/bin/sh\n[ "$2" = GET ] && echo \'{{"data":{{"ses_child":{{}}}}}}\' || echo "$3 $5" >> {log}\n')
    stub.chmod(0o755)

    def run(*args, session="ses_me"):
        env = {**os.environ, "OPENCODE_DB": str(db), "OPENCODE_BIN": str(stub), "OPENCODE_SESSION_ID": session}
        r = subprocess.run([str(ROOT / "bin/thread"), *args], capture_output=True, text=True, env=env)
        return r, log.read_text().splitlines()

    return run


def archived(calls):
    return sorted(c.split()[0].rsplit("/", 1)[1] for c in calls if '"archived": true' in c)


def test_archive_idle_goes_by_the_last_user_message_and_spares_running_work(opencode):
    result, calls = opencode("archive-idle", session="")
    assert result.returncode == 0, result.stderr
    assert archived(calls) == ["ses_me", "ses_plan"]


def test_archive_others_keeps_this_session_and_other_threads(opencode):
    _, calls = opencode("archive-others")
    assert archived(calls) == ["ses_fresh", "ses_plan"]


@pytest.mark.parametrize("cmd", ["archive-idle", "archive-others"])
def test_dry_run_archives_nothing(opencode, cmd):
    result, calls = opencode(cmd, "--dry-run")
    assert "WOULD ARCHIVE" in result.stdout and calls == []


def test_name_sets_the_title_and_refuses_one_without_a_thread(opencode):
    result, calls = opencode("name", "just words")
    assert result.returncode != 0 and calls == []
    _, calls = opencode("name", "PROJ-7000: build")
    assert calls == ['/api/session/ses_me {"title": "PROJ-7000: build"}']


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_script_and_plugin_name_threads_the_same_way(monkeypatch):
    titles = ["proj-10435 x", "Epic PROJ-101 plan", "UTF-8 bug", "Setup: a: b", "MR !283 review", "Reflect 2026-12-21", ": x", ""]
    monkeypatch.setattr(sys, "dont_write_bytecode", True)
    loader = SourceFileLoader("thread", str(ROOT / "bin/thread"))
    mod = importlib.util.module_from_spec(importlib.util.spec_from_loader("thread", loader))
    loader.exec_module(mod)
    js = "import(process.argv[1]).then(m => console.log(JSON.stringify(JSON.parse(process.argv[2]).map(m.threadOf))))"
    out = subprocess.run(
        ["node", "--no-warnings", "-e", js, str(ROOT / "plugins/threads/gui/threads.ts"), json.dumps(titles)],
        capture_output=True, text=True, check=True,
    ).stdout
    assert json.loads(out) == [mod.thread_of(t) or None for t in titles]
