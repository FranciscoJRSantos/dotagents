"""bin/clean-agent-files deletes for good, so these tests are about what must survive."""

import importlib.util
import subprocess
import sys
import time
from importlib.machinery import SourceFileLoader
from pathlib import Path

import pytest

SCRIPT = Path(__file__).parent.parent / "bin/clean-agent-files"


@pytest.fixture
def clean(tmp_path, monkeypatch, capsys):
    """Run with the clock moved forward: file change times cannot be set back."""
    monkeypatch.setattr(sys, "dont_write_bytecode", True)
    loader = SourceFileLoader("clean_agent_files", str(SCRIPT))
    mod = importlib.util.module_from_spec(importlib.util.spec_from_loader("clean_agent_files", loader))
    loader.exec_module(mod)
    real = time.time

    def run(days, *args):
        monkeypatch.setattr(mod.time, "time", lambda: real() + days * 86400)
        monkeypatch.setattr(sys, "argv", ["clean-agent-files", *args, str(tmp_path)])
        mod.main()
        return capsys.readouterr().out

    return run


def put(root, rel):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text("x")
    return p


def test_limits_are_30_days_for_notes_and_90_for_archived_work(tmp_path, clean):
    note, work = put(tmp_path, ".agents/notes/sub/a.md"), put(tmp_path, "repo/.agents/archive/slug/board.md")
    clean(29)
    assert note.exists()
    clean(31)
    assert not note.exists() and work.exists()
    clean(91)
    assert not work.parent.exists()


def test_everything_else_survives(tmp_path, clean):
    repo = tmp_path / "repo"
    keep = [
        put(repo, ".agents/notes/tracked.md"),
        put(repo, ".agents/archive/tracked/board.md"),
        put(repo, ".agents/artifacts/live/board.md"),
        put(repo, ".agents/conventions.md"),
        put(tmp_path, "archive-2026-01-01/.agents/notes/old.md"),
    ]
    subprocess.run(["git", "init", "-q", repo], check=True)
    subprocess.run(["git", "-C", repo, "add", "-f", *keep[:2]], check=True)
    elsewhere = put(tmp_path, "elsewhere/x.md")
    (repo / ".agents/archive/link").symlink_to(elsewhere.parent)
    assert "0 item(s)" in clean(400)
    assert all(p.exists() for p in [*keep, elsewhere])


def test_dry_run_deletes_nothing(tmp_path, clean):
    note = put(tmp_path, ".agents/notes/a.md")
    assert "WOULD DELETE" in clean(400, "--dry-run") and note.exists()
