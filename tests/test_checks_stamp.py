"""bin/checks-stamp: record and compare the tree that last passed the full suite."""

import os
import subprocess
from pathlib import Path

import pytest

STAMP = Path(__file__).resolve().parent.parent / "bin" / "checks-stamp"


def git(repo, *args):
    return subprocess.run(
        ["git", "-C", str(repo), *args], capture_output=True, text=True, check=True
    ).stdout.strip()


def stamp(repo, *args):
    return subprocess.run(
        [str(STAMP), *map(str, args)], cwd=repo, capture_output=True, text=True
    )


@pytest.fixture
def repo(tmp_path):
    git(tmp_path, "init", "-q", "-b", "main")
    git(tmp_path, "config", "user.email", "t@example.com")
    git(tmp_path, "config", "user.name", "T")
    (tmp_path / ".gitignore").write_text(".agents/\n")
    (tmp_path / "a.py").write_text("x = 1\n")
    git(tmp_path, "add", ".")
    git(tmp_path, "commit", "-q", "-m", "init")
    (tmp_path / ".agents").mkdir()
    board = tmp_path / ".agents" / "board.org"
    board.write_text(
        "#+TITLE: Board: x\n#+TODO: TODO DOING | DONE SKIPPED\n\n* TODO Slice 1: x\n"
    )
    return tmp_path


def tree_of(repo):
    return git(repo, "rev-parse", "HEAD^{tree}")


def commit(repo, name, text, msg):
    (repo / name).write_text(text)
    git(repo, "add", name)
    git(repo, "commit", "-q", "-m", msg)


def test_write_stamps_head_tree_into_the_header(repo):
    board = repo / ".agents" / "board.org"
    result = stamp(repo, "write", board, tree_of(repo))
    assert result.returncode == 0, result.stderr
    tree = git(repo, "rev-parse", "HEAD^{tree}")
    lines = board.read_text().splitlines()
    assert lines[:3] == [
        "#+TITLE: Board: x",
        "#+TODO: TODO DOING | DONE SKIPPED",
        f"#+CHECKS_PASSED_TREE: {tree}",
    ]
    assert "* TODO Slice 1: x" in lines


def test_write_replaces_an_existing_stamp(repo):
    board = repo / ".agents" / "board.org"
    stamp(repo, "write", board, tree_of(repo))
    commit(repo, "b.py", "y = 2\n", "more")
    stamp(repo, "write", board, tree_of(repo))
    text = board.read_text()
    assert text.count("#+CHECKS_PASSED_TREE:") == 1
    assert git(repo, "rev-parse", "HEAD^{tree}") in text


def test_check_matches_the_stamped_tree(repo):
    board = repo / ".agents" / "board.org"
    stamp(repo, "write", board, tree_of(repo))
    result = stamp(repo, "check", board)
    assert result.returncode == 0
    assert result.stdout.strip() == "MATCH"


def test_check_is_stale_after_a_commit(repo):
    board = repo / ".agents" / "board.org"
    stamp(repo, "write", board, tree_of(repo))
    commit(repo, "b.py", "y = 2\n", "more")
    result = stamp(repo, "check", board)
    assert result.returncode == 1
    assert result.stdout.strip() == "STALE"


def test_check_is_stale_without_a_stamp_or_file(repo):
    assert (
        stamp(repo, "check", repo / ".agents" / "board.org").stdout.strip() == "STALE"
    )
    assert stamp(repo, "check", repo / ".agents" / "missing.org").returncode == 1


def test_check_matches_when_any_file_carries_the_tree(repo):
    board = repo / ".agents" / "board.org"
    review = repo / ".agents" / "review.org"
    review.write_text("#+TITLE: Review\n")
    stamp(repo, "write", review, tree_of(repo))
    assert stamp(repo, "check", board, review).stdout.strip() == "MATCH"


def test_dirty_tree_refuses_write_and_is_stale(repo):
    board = repo / ".agents" / "board.org"
    stamp(repo, "write", board, tree_of(repo))
    (repo / "a.py").write_text("x = 2\n")
    assert stamp(repo, "check", board).stdout.strip() == "STALE"
    result = stamp(repo, "write", board, tree_of(repo))
    assert result.returncode == 1
    assert "dirty" in result.stderr
    assert stamp(repo, "tree").returncode == 1


def test_stamp_survives_autosquash(repo):
    commit(repo, "b.py", "y = 2\n", "slice 1")
    target = git(repo, "rev-parse", "HEAD")
    commit(repo, "c.py", "z = 3\n", "slice 2")
    commit(repo, "b.py", "y = 22\n", "fixup! slice 1")
    board = repo / ".agents" / "board.org"
    stamp(repo, "write", board, tree_of(repo))
    base = git(repo, "rev-list", "--max-parents=0", "HEAD")
    subprocess.run(
        ["git", "-C", str(repo), "rebase", "-q", "-i", "--autosquash", base],
        env={**os.environ, "GIT_SEQUENCE_EDITOR": ":"},
        check=True,
        capture_output=True,
    )
    assert git(repo, "rev-parse", "HEAD") != target
    assert stamp(repo, "check", board).stdout.strip() == "MATCH"


def test_tree_prints_the_clean_head_tree(repo):
    result = stamp(repo, "tree")
    assert result.returncode == 0
    assert result.stdout.strip() == tree_of(repo)


def test_write_refuses_a_tree_other_than_the_tested_one(repo):
    board = repo / ".agents" / "board.org"
    tested = tree_of(repo)
    commit(repo, "b.py", "y = 2\n", "landed after the suite ran")
    result = stamp(repo, "write", board, tested)
    assert result.returncode == 1
    assert "CHECKS_PASSED_TREE" not in board.read_text()


def test_usage_errors_exit_2(repo, tmp_path_factory):
    assert stamp(repo).returncode == 2
    assert stamp(repo, "bogus", "x.org").returncode == 2
    assert stamp(repo, "write", repo / ".agents" / "board.org").returncode == 2
    outside = tmp_path_factory.mktemp("not-a-repo")
    assert stamp(outside, "tree").returncode == 2
