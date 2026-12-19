"""Tests for the shared bin/ scripts deployed to ~/.agents/bin/.

Each script is driven through subprocess, the way skills call it. artifact-dir
runs inside a throwaway git repo in tmp_path so the branch name (and its ticket
key) is under test control.
"""

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
BIN = ROOT / "bin"
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "md2org"


def run(script, *args, cwd=None, stdin=None):
    return subprocess.run(
        [str(BIN / script), *map(str, args)],
        cwd=cwd,
        input=stdin,
        capture_output=True,
        text=True,
    )


# ── slug ───────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "text, expected",
    [
        ("Org artifacts & per-work folders!", "org-artifacts-per-work-folders"),
        ("  --Hello,   World--  ", "hello-world"),
        ("PROJ-123 Fix the login redirect", "proj-123-fix-the-login-redirect"),
        ("Ünïcode café: déjà vu", "unicode-cafe-deja-vu"),
    ],
)
def test_slug_normalises(text, expected):
    result = run("slug", text)
    assert result.returncode == 0, result.stderr
    assert result.stdout == expected + "\n"


def test_slug_cuts_long_titles_on_a_word_boundary():
    text = "Migrate the agent artifacts from markdown to org and group them per work"
    out = run("slug", text).stdout.strip()
    assert len(out) <= 40
    assert out == "migrate-the-agent-artifacts-from"
    assert text.lower().replace(" ", "-").startswith(out)


def test_slug_hard_cuts_a_single_overlong_word():
    out = run("slug", "a" * 60).stdout.strip()
    assert out == "a" * 40


def test_slug_rejects_input_with_no_usable_characters():
    result = run("slug", "!!! ???")
    assert result.returncode != 0
    assert result.stdout == ""


# ── org-check ──────────────────────────────────────────────────────────

CLEAN_ORG = """#+TITLE: Clean
#+CREATED: 2026-11-06T00:00:00Z

* Heading
Some *bold* text, =code= and [[https://example.com][a link]].

#+begin_src bash
# a shell comment, not a heading
echo `date` **not bold** [x](https://example.com)
```
#+end_src

#+BEGIN_SRC python
# uppercase block markers are skipped too
x = "`tick`"
#+END_SRC
"""


def test_org_check_passes_a_clean_file(tmp_path):
    f = tmp_path / "clean.org"
    f.write_text(CLEAN_ORG)
    result = run("org-check", f)
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout == ""


@pytest.mark.parametrize(
    "leftover",
    [
        "```bash",
        "# A markdown heading",
        "### Deeper heading",
        "Some **bold** text",
        "See [docs](https://example.com)",
        "Run `make lint` first",
    ],
)
def test_org_check_flags_markdown_leftovers_outside_blocks(tmp_path, leftover):
    f = tmp_path / "bad.org"
    f.write_text(CLEAN_ORG + "\n" + leftover + "\n")
    result = run("org-check", f)
    assert result.returncode == 1
    line_no = len(CLEAN_ORG.splitlines()) + 2
    assert result.stdout.startswith(f"{f}:{line_no}: ")
    assert leftover in result.stdout


def test_org_check_ignores_markdown_quoted_in_verbatim_spans(tmp_path):
    f = tmp_path / "quoted.org"
    f.write_text(CLEAN_ORG + "Leftovers are =**bold**=, ~`code`~ and =](http= links.\n")
    result = run("org-check", f)
    assert result.returncode == 0, result.stdout


def test_org_check_still_flags_leftovers_next_to_verbatim_spans(tmp_path):
    f = tmp_path / "mixed.org"
    f.write_text(CLEAN_ORG + "Run =make= and **then** =lint=.\n")
    assert run("org-check", f).returncode == 1


def test_org_check_does_not_treat_stray_equals_as_a_verbatim_span(tmp_path):
    f = tmp_path / "stray.org"
    f.write_text(CLEAN_ORG + "invoice a=3: **bold** x=8 total\n")
    assert run("org-check", f).returncode == 1


def test_org_check_flags_an_unclosed_block(tmp_path):
    f = tmp_path / "unclosed.org"
    f.write_text("* Heading\n#+begin_src sh\necho hi\nRun `x` here\n")
    result = run("org-check", f)
    assert result.returncode == 1
    assert f"{f}:2: " in result.stdout
    assert "unclosed" in result.stdout


def test_org_check_checks_every_file_and_resets_blocks_per_file(tmp_path):
    first = tmp_path / "first.org"
    first.write_text("#+begin_src sh\n#+end_src\n")
    second = tmp_path / "second.org"
    second.write_text("Run `x` here\n")
    result = run("org-check", first, second)
    assert result.returncode == 1
    assert result.stdout.startswith(f"{second}:1: ")


def test_org_check_errors_on_a_missing_file(tmp_path):
    result = run("org-check", tmp_path / "missing.org")
    assert result.returncode == 2


# ── md2org ─────────────────────────────────────────────────────────────

MD = """# My title

Intro with **bold**, `code` and a [link](https://example.com).

## Section

```bash
# comment
echo hi
```

| A | B |
|---|---|
| 1 | 2 |
"""


def test_md2org_converts_and_prepends_keywords(tmp_path):
    src = tmp_path / "in.md"
    src.write_text(MD)
    out = tmp_path / "out.org"
    result = run("md2org", src, out, "TICKET=PROJ-1", "STATUS=clean")
    assert result.returncode == 0, result.stdout + result.stderr
    lines = out.read_text().splitlines()
    assert lines[0] == "#+TITLE: My title"
    assert lines[1].startswith("#+CREATED: ")
    assert lines[1] != "#+CREATED: "
    assert lines[2:4] == ["#+TICKET: PROJ-1", "#+STATUS: clean"]
    body = "\n".join(lines)
    assert not re.search(r"^\s*:CUSTOM_ID:", body, re.M)
    assert "*bold*" in body and "=code=" in body
    assert "#+begin_src sh" in body  # pandoc maps bash to sh
    assert "** Section" in body


def test_md2org_explicit_title_and_created_win(tmp_path):
    src = tmp_path / "in.md"
    src.write_text(MD)
    out = tmp_path / "out.org"
    result = run("md2org", src, out, "TITLE=Given", "CREATED=2026-01-01T00:00:00Z")
    assert result.returncode == 0, result.stderr
    lines = out.read_text().splitlines()
    assert lines[:2] == ["#+TITLE: Given", "#+CREATED: 2026-01-01T00:00:00Z"]
    assert sum(1 for line in lines if line.startswith("#+TITLE:")) == 1


def test_md2org_omits_empty_keywords(tmp_path):
    src = tmp_path / "in.md"
    src.write_text(MD)
    out = tmp_path / "out.org"
    assert run("md2org", src, out, "TICKET=").returncode == 0
    assert "#+TICKET" not in out.read_text()


def test_md2org_title_falls_back_to_file_name(tmp_path):
    src = tmp_path / "notes.md"
    src.write_text("Just a paragraph.\n")
    out = tmp_path / "out.org"
    assert run("md2org", src, out).returncode == 0
    assert out.read_text().splitlines()[0] == "#+TITLE: notes"


def test_md2org_stdin_title_falls_back_to_output_name(tmp_path):
    out = tmp_path / "decisions.org"
    assert run("md2org", "-", out, stdin="No heading here.\n").returncode == 0
    assert out.read_text().splitlines()[0] == "#+TITLE: decisions"


def test_md2org_reads_stdin(tmp_path):
    out = tmp_path / "out.org"
    result = run("md2org", "-", out, "TITLE=From stdin", stdin=MD)
    assert result.returncode == 0, result.stderr
    assert "** Section" in out.read_text()


def test_md2org_rejects_bad_keyword_arguments(tmp_path):
    src = tmp_path / "in.md"
    src.write_text(MD)
    for bad in ["ticket=x", "NOEQUALS"]:
        result = run("md2org", src, tmp_path / "out.org", bad)
        assert result.returncode == 2, bad


def test_md2org_fails_when_leftovers_survive(tmp_path):
    # Escaped backticks pass through pandoc verbatim, so a Markdown code span
    # survives conversion and must be caught by org-check.
    src = tmp_path / "in.md"
    src.write_text("Intro.\n\nRun \\`leaked\\` here.\n")
    out = tmp_path / "out.org"
    result = run("md2org", src, out)
    assert result.returncode == 1
    assert "`leaked`" in result.stdout


@pytest.mark.parametrize("fixture", sorted(FIXTURES.glob("*.md")), ids=lambda p: p.name)
def test_md2org_converts_real_artifacts_clean(tmp_path, fixture):
    out = tmp_path / "out.org"
    result = run("md2org", fixture, out)
    assert result.returncode == 0, result.stdout + result.stderr
    assert not re.search(r"^\s*:CUSTOM_ID:", out.read_text(), re.M)


# ── artifact-dir ───────────────────────────────────────────────────────


def git_repo(path, branch="main"):
    subprocess.run(["git", "init", "-q", "-b", branch, str(path)], check=True)
    return path


def work(repo, slug, where="artifacts", ticket=None):
    d = repo / ".agents" / where / slug
    d.mkdir(parents=True)
    header = f"#+TITLE: {slug}\n" + (f"#+TICKET: {ticket}\n" if ticket else "")
    (d / "decisions.org").write_text(header)
    return d


def test_artifact_dir_none_without_agents_dir(tmp_path):
    repo = git_repo(tmp_path)
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 1
    assert result.stdout == "NONE\n"


def test_artifact_dir_none_with_only_archived_work(tmp_path):
    repo = git_repo(tmp_path)
    work(repo, "old", where="archive")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 1
    assert result.stdout == "NONE\n"
    assert (repo / ".agents/archive/old").is_dir()


def test_artifact_dir_picks_the_only_active_folder(tmp_path):
    repo = git_repo(tmp_path)
    work(repo, "only-one")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 0
    assert result.stdout == "ARTIFACT_DIR=.agents/artifacts/only-one\n"


def test_artifact_dir_ambiguous_with_two_active_folders(tmp_path):
    repo = git_repo(tmp_path)
    work(repo, "beta")
    work(repo, "alpha")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 1
    assert result.stdout == "AMBIGUOUS: alpha beta\n"


def test_artifact_dir_explicit_slug_wins(tmp_path):
    repo = git_repo(tmp_path, branch="feat/PROJ-9-other")
    work(repo, "alpha")
    work(repo, "beta", ticket="PROJ-9")
    result = run("artifact-dir", "alpha", cwd=repo)
    assert result.returncode == 0
    assert result.stdout == "ARTIFACT_DIR=.agents/artifacts/alpha\n"


def test_artifact_dir_explicit_slug_not_found(tmp_path):
    repo = git_repo(tmp_path)
    work(repo, "alpha")
    result = run("artifact-dir", "typo", cwd=repo)
    assert result.returncode == 1
    assert result.stdout == "NOT FOUND: typo\n"


def test_artifact_dir_matches_branch_ticket_via_keyword(tmp_path):
    repo = git_repo(tmp_path, branch="feat/PROJ-42-login")
    work(repo, "alpha")
    work(repo, "login-redirect", ticket="PROJ-42")
    work(repo, "proj-4-decoy", ticket="PROJ-4")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 0
    assert result.stdout == "ARTIFACT_DIR=.agents/artifacts/login-redirect\n"


def test_artifact_dir_ticket_matching_two_active_folders_is_ambiguous(tmp_path):
    repo = git_repo(tmp_path, branch="feat/PROJ-42-login")
    work(repo, "login-b", ticket="PROJ-42")
    work(repo, "login-a", ticket="PROJ-42")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 1
    assert result.stdout == "AMBIGUOUS: login-a login-b\n"


def test_artifact_dir_ticket_prefers_the_active_folder_over_archived(tmp_path):
    repo = git_repo(tmp_path, branch="feat/PROJ-42-login")
    work(repo, "login-old", where="archive", ticket="PROJ-42")
    work(repo, "login-new", ticket="PROJ-42")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 0
    assert result.stdout == "ARTIFACT_DIR=.agents/artifacts/login-new\n"
    assert (repo / ".agents/archive/login-old").is_dir()


def test_artifact_dir_ticket_matching_two_archived_folders_is_ambiguous(tmp_path):
    repo = git_repo(tmp_path, branch="feat/PROJ-42-login")
    work(repo, "login", where="archive", ticket="PROJ-42")
    work(repo, "login-20261106", where="archive", ticket="PROJ-42")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 1
    assert result.stdout == "AMBIGUOUS: login login-20261106\n"


def test_artifact_dir_ticket_without_match_falls_back_to_only_folder(tmp_path):
    repo = git_repo(tmp_path, branch="feat/PROJ-7-x")
    work(repo, "only-one")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 0
    assert result.stdout == "ARTIFACT_DIR=.agents/artifacts/only-one\n"


def test_artifact_dir_reopens_archived_explicit_slug(tmp_path):
    repo = git_repo(tmp_path)
    work(repo, "shipped", where="archive")
    result = run("artifact-dir", "shipped", cwd=repo)
    assert result.returncode == 0
    assert (
        result.stdout
        == "REOPENED: shipped\nLEGACY ORG: shipped\nARTIFACT_DIR=.agents/artifacts/shipped\n"
    )
    assert (repo / ".agents/artifacts/shipped/decisions.org").is_file()
    assert not (repo / ".agents/archive/shipped").exists()


def test_artifact_dir_reopens_archived_ticket_match(tmp_path):
    repo = git_repo(tmp_path, branch="PROJ-5-fixups")
    work(repo, "other")
    work(repo, "proj-5-thing", where="archive", ticket="PROJ-5")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 0
    assert (
        result.stdout
        == "REOPENED: proj-5-thing\nLEGACY ORG: proj-5-thing\nARTIFACT_DIR=.agents/artifacts/proj-5-thing\n"
    )


def work_md(repo, slug, where="artifacts", ticket=None, body="Body.\n"):
    d = repo / ".agents" / where / slug
    d.mkdir(parents=True)
    front = "---\n" + (f"ticket: {ticket}\n" if ticket else "") + "---\n"
    (d / "decisions.md").write_text(front + body)
    return d


def test_artifact_dir_matches_ticket_in_active_markdown_frontmatter(tmp_path):
    repo = git_repo(tmp_path, branch="feat/PROJ-42-login")
    work_md(repo, "alpha")
    work_md(repo, "login-redirect", ticket="PROJ-42")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 0
    assert result.stdout == "ARTIFACT_DIR=.agents/artifacts/login-redirect\n"


def test_artifact_dir_ignores_a_ticket_line_in_the_markdown_body(tmp_path):
    repo = git_repo(tmp_path, branch="feat/PROJ-42-login")
    work_md(repo, "decoy", body="ticket: PROJ-42\n")
    work_md(repo, "login-redirect", ticket="PROJ-42")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 0
    assert result.stdout == "ARTIFACT_DIR=.agents/artifacts/login-redirect\n"


def test_artifact_dir_matching_two_markdown_folders_is_ambiguous(tmp_path):
    repo = git_repo(tmp_path, branch="feat/PROJ-42-login")
    work_md(repo, "login-b", ticket="PROJ-42")
    work_md(repo, "login-a", ticket="PROJ-42")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 1
    assert result.stdout == "AMBIGUOUS: login-a login-b\n"


def test_artifact_dir_matches_archived_markdown_ticket_without_a_legacy_note(tmp_path):
    repo = git_repo(tmp_path, branch="feat/PROJ-42-login")
    work_md(repo, "login-old", where="archive", ticket="PROJ-42")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 0
    assert (
        result.stdout
        == "REOPENED: login-old\nARTIFACT_DIR=.agents/artifacts/login-old\n"
    )


def test_artifact_dir_reopened_org_folder_is_reported_as_legacy_org(tmp_path):
    repo = git_repo(tmp_path, branch="feat/PROJ-42-login")
    work(repo, "login-old", where="archive", ticket="PROJ-42")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 0
    assert (
        result.stdout == "REOPENED: login-old\nLEGACY ORG: login-old\n"
        "ARTIFACT_DIR=.agents/artifacts/login-old\n"
    )


def test_artifact_dir_warns_on_legacy_layout_without_moving(tmp_path):
    repo = git_repo(tmp_path)
    work(repo, "only-one")
    legacy = repo / ".agents/artifacts/main-plan.md"
    legacy.write_text("---\nartifact: plan\n---\n")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 0
    assert result.stdout == "ARTIFACT_DIR=.agents/artifacts/only-one\n"
    assert "LEGACY LAYOUT" in result.stderr
    assert legacy.is_file()


@pytest.mark.parametrize("legacy", ["handoffs/20260101-000000.md", "STATE.md"])
def test_artifact_dir_warns_on_legacy_handoffs_and_state(tmp_path, legacy):
    repo = git_repo(tmp_path)
    path = repo / ".agents" / legacy
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("x")
    assert "LEGACY LAYOUT" in run("artifact-dir", cwd=repo).stderr


def test_artifact_dir_new_layout_global_handoff_is_not_legacy(tmp_path):
    repo = git_repo(tmp_path)
    path = repo / ".agents/handoffs/20260101-000000.org"
    path.parent.mkdir(parents=True)
    path.write_text("x")
    (repo / ".agents/STATE.org").write_text("x")
    result = run("artifact-dir", cwd=repo)
    assert result.returncode == 1
    assert result.stdout == "NONE\n"
    assert result.stderr == ""


# ── artifact-dir in a linked git worktree ──────────────────────────────


def git(repo, *args):
    return subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-C", str(repo), *args],
        check=True,
        capture_output=True,
        text=True,
    ).stdout


def repo_with_worktree(tmp_path, track_conventions, track_gitignore=True):
    main = git_repo(tmp_path / "main")
    (main / "README").write_text("x")
    if track_conventions:
        (main / ".agents").mkdir()
        if track_gitignore:
            (main / ".agents/.gitignore").write_text(
                "*\n!.gitignore\n!conventions.md\n"
            )
        (main / ".agents/conventions.md").write_text("rules\n")
    git(main, "add", "-A")
    git(main, "commit", "-qm", "init")
    work(main, "feat")
    (main / ".agents/STATE.org").write_text("#+TITLE: State\n")
    wt = tmp_path / "wt"
    git(main, "worktree", "add", "-q", "--detach", str(wt))
    return main, wt


@pytest.mark.parametrize("track_conventions", [True, False])
def test_artifact_dir_in_worktree_shares_main_checkout_state(
    tmp_path, track_conventions
):
    main, wt = repo_with_worktree(tmp_path, track_conventions)
    result = run("artifact-dir", cwd=wt)
    assert result.returncode == 0, result.stderr
    assert result.stdout == "ARTIFACT_DIR=.agents/artifacts/feat\n"
    assert (wt / ".agents/STATE.org").read_text() == "#+TITLE: State\n"
    (wt / ".agents/artifacts/feat/board.org").write_text("b")
    assert (main / ".agents/artifacts/feat/board.org").read_text() == "b"
    assert git(wt, "status", "--porcelain") == ""


def test_artifact_dir_in_worktree_stays_clean_without_a_tracked_gitignore(tmp_path):
    main, wt = repo_with_worktree(
        tmp_path, track_conventions=True, track_gitignore=False
    )
    git(main, "status", "--porcelain")  # main shows its untracked state; not under test
    result = run("artifact-dir", cwd=wt)
    assert result.returncode == 0
    assert git(wt, "status", "--porcelain") == ""


def test_artifact_dir_in_worktree_repairs_a_dangling_link(tmp_path):
    main, wt = repo_with_worktree(tmp_path, track_conventions=False)
    (wt / ".agents").symlink_to(tmp_path / "moved-away")
    result = run("artifact-dir", cwd=wt)
    assert result.stdout == "ARTIFACT_DIR=.agents/artifacts/feat\n"
    assert (wt / ".agents").resolve() == (main / ".agents").resolve()


def test_artifact_dir_in_worktree_links_entries_created_later(tmp_path):
    main, wt = repo_with_worktree(tmp_path, track_conventions=True)
    run("artifact-dir", cwd=wt)
    (main / ".agents/handoffs").mkdir()
    run("artifact-dir", cwd=wt)
    assert (wt / ".agents/handoffs").resolve() == (main / ".agents/handoffs").resolve()


def test_artifact_dir_in_worktree_keeps_its_own_entries(tmp_path):
    main, wt = repo_with_worktree(tmp_path, track_conventions=True)
    (wt / ".agents/STATE.org").write_text("worktree state\n")
    result = run("artifact-dir", cwd=wt)
    assert (wt / ".agents/STATE.org").read_text() == "worktree state\n"
    assert not (wt / ".agents/STATE.org").is_symlink()
    assert result.returncode == 0


@pytest.mark.parametrize("track_conventions", [True, False])
@pytest.mark.parametrize("force", [False, True])
def test_removing_the_worktree_keeps_main_checkout_state(
    tmp_path, track_conventions, force
):
    main, wt = repo_with_worktree(tmp_path, track_conventions)
    run("artifact-dir", cwd=wt)
    git(main, "worktree", "remove", *(["--force"] if force else []), str(wt))
    assert (main / ".agents/artifacts/feat/decisions.org").exists()
    assert (main / ".agents/STATE.org").exists()


def state_block(skill):
    """The STATE.md update block from a skill, from `STATE=` to its final fm set."""
    text = (ROOT / "skills" / skill / "SKILL.md").read_text()
    match = re.search(
        r'^STATE=.*?^~/.agents/bin/fm set "\$STATE" position "\$POSITION"$',
        text,
        re.S | re.M,
    )
    assert match, skill
    return re.sub(r"~/\.agents/bin/", str(BIN) + "/", match.group(0))


@pytest.mark.parametrize("skill", ["build", "handoff"])
def test_state_update_block_fails_cleanly_without_agents_dir(tmp_path, skill):
    script = re.sub(r"^POSITION=.*$", "POSITION=x", state_block(skill), flags=re.M)
    (tmp_path / ".tmp").write_text("keep")
    result = subprocess.run(
        ["bash", "-c", script], cwd=tmp_path, capture_output=True, text=True
    )
    assert result.returncode != 0
    assert (tmp_path / ".tmp").read_text() == "keep"


@pytest.mark.parametrize("track_conventions", [True, False])
@pytest.mark.parametrize("skill", ["build", "handoff"])
def test_state_update_block_writes_through_the_worktree_link(
    tmp_path, skill, track_conventions
):
    main, wt = repo_with_worktree(tmp_path, track_conventions)
    (main / ".agents/STATE.md").write_text("---\ntitle: State\n---\n\n# State\n")
    run("artifact-dir", cwd=wt)
    git(wt, "checkout", "-q", "-b", "state-test")
    script = re.sub(r"^POSITION=.*$", "POSITION=moved", state_block(skill), flags=re.M)
    subprocess.run(["bash", "-c", script], cwd=wt, check=True, capture_output=True)
    linked = wt / ".agents" if not track_conventions else wt / ".agents/STATE.md"
    assert linked.is_symlink()
    state = (main / ".agents/STATE.md").read_text()
    assert "position: moved" in state
    assert "branch: state-test" in state and "updated:" in state


def test_artifact_dir_in_main_checkout_creates_no_links(tmp_path):
    main, _ = repo_with_worktree(tmp_path, track_conventions=True)
    run("artifact-dir", cwd=main)
    assert not any(p.is_symlink() for p in (main / ".agents").iterdir())


# ── handoff-session ────────────────────────────────────────────────────

FAKE_OPENCODE = """#!/usr/bin/env python3
import json, os, sys
json.dump({"argv": sys.argv[1:], "cwd": os.getcwd(), "pwd": os.environ.get("PWD")},
          open(os.environ["FAKE_OPENCODE_OUT"], "w"))
"""


def fake_opencode_env(tmp_path, session_id="ses_1"):
    import sqlite3

    db = tmp_path / "opencode.db"
    con = sqlite3.connect(db)
    con.execute("create table session_v2 (id text primary key, agent text, model text)")
    con.execute(
        "insert into session_v2 values (?, ?, ?)",
        ("ses_1", "work", '{"id":"opus","providerID":"claude-agent","variant":"high"}'),
    )
    con.commit()
    con.close()
    fake = tmp_path / "opencode"
    fake.write_text(FAKE_OPENCODE)
    fake.chmod(0o755)
    env = {
        "PATH": "/usr/bin:/bin",
        "HOME": str(tmp_path),
        "OPENCODE_DB": str(db),
        "OPENCODE_BIN": str(fake),
        "FAKE_OPENCODE_OUT": str(tmp_path / "call.json"),
    }
    if session_id:
        env["OPENCODE_SESSION_ID"] = session_id
    return env


def run_env(script, *args, cwd, env):
    return subprocess.run(
        [str(BIN / script), *map(str, args)],
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
    )


def wait_for(path, seconds=5.0):
    import time

    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if path.exists() and path.stat().st_size:
            return json.loads(path.read_text())
        time.sleep(0.05)
    raise AssertionError(f"{path} never written")


def test_handoff_session_starts_the_next_session_in_the_repo(tmp_path):
    repo = git_repo(tmp_path / "repo")
    handoff = work(repo, "feat") / "handoffs" / "20261206-120000.org"
    handoff.parent.mkdir()
    handoff.write_text("x")
    env = fake_opencode_env(tmp_path)
    result = run_env(
        "handoff-session",
        ".agents/artifacts/feat/handoffs/20261206-120000.org",
        "review the PoC",
        cwd=repo,
        env=env,
    )
    assert result.returncode == 0, result.stderr
    call = wait_for(tmp_path / "call.json")
    argv = call["argv"]
    assert argv[0] == "run"
    assert argv[argv.index("--agent") + 1] == "work"
    assert argv[argv.index("--model") + 1] == "claude-agent/opus#high"
    assert argv[argv.index("--title") + 1] == "feat: review the PoC"
    assert "--auto" not in argv
    assert str(handoff.resolve()) in argv[-1] and "wait for my go" in argv[-1]
    assert call["cwd"] == call["pwd"] == str(repo.resolve())
    assert "feat: review the PoC" in result.stdout


def test_handoff_session_outside_opencode_prints_the_manual_step(tmp_path):
    repo = git_repo(tmp_path / "repo")
    env = fake_opencode_env(tmp_path, session_id=None)
    (repo / "x.org").write_text("x")
    result = run_env("handoff-session", "x.org", "next", cwd=repo, env=env)
    assert result.returncode == 0
    assert "Read " in result.stdout and "x.org" in result.stdout
    assert not (tmp_path / "call.json").exists()


def test_handoff_session_unknown_session_falls_back_to_the_manual_step(tmp_path):
    repo = git_repo(tmp_path / "repo")
    env = fake_opencode_env(tmp_path, session_id="ses_missing")
    (repo / "x.org").write_text("x")
    result = run_env("handoff-session", "x.org", "next", cwd=repo, env=env)
    assert result.returncode == 0
    assert "Read " in result.stdout
    assert not (tmp_path / "call.json").exists()


def test_handoff_session_malformed_model_falls_back_to_the_manual_step(tmp_path):
    import sqlite3

    repo = git_repo(tmp_path / "repo")
    (repo / "h.org").write_text("x")
    env = fake_opencode_env(tmp_path)
    con = sqlite3.connect(env["OPENCODE_DB"])
    con.execute("update session_v2 set model = 'not-json'")
    con.commit()
    con.close()
    result = run_env("handoff-session", "h.org", "next", cwd=repo, env=env)
    assert result.returncode == 0, result.stderr
    assert result.stdout.startswith("MANUAL:")
    assert not (tmp_path / "call.json").exists()


def test_handoff_session_rejects_a_missing_handoff(tmp_path):
    repo = git_repo(tmp_path / "repo")
    env = fake_opencode_env(tmp_path)
    result = run_env("handoff-session", "nope.org", "next", cwd=repo, env=env)
    assert result.returncode != 0
    assert "nope.org" in result.stderr
    assert not (tmp_path / "call.json").exists()


def test_handoff_session_child_gets_no_session_id_and_the_right_slug(tmp_path):
    repo = git_repo(tmp_path / "artifacts" / "repo")
    handoff = work(repo, "feat") / "handoffs" / "h.org"
    handoff.parent.mkdir()
    handoff.write_text("x")
    env = fake_opencode_env(tmp_path)
    (tmp_path / "opencode").write_text(
        FAKE_OPENCODE.replace(
            '"pwd": os.environ.get("PWD")',
            '"pwd": os.environ.get("PWD"), "sid": os.environ.get("OPENCODE_SESSION_ID")',
        )
    )
    run_env("handoff-session", handoff, "next", cwd=repo, env=env)
    call = wait_for(tmp_path / "call.json")
    assert call["sid"] is None
    assert call["argv"][call["argv"].index("--title") + 1] == "feat: next"


def test_handoff_session_missing_binary_falls_back_to_the_manual_step(tmp_path):
    repo = git_repo(tmp_path / "repo")
    (repo / "h.org").write_text("x")
    env = {**fake_opencode_env(tmp_path), "OPENCODE_BIN": str(tmp_path / "nonexistent")}
    result = run_env("handoff-session", "h.org", "next", cwd=repo, env=env)
    assert result.returncode == 0, result.stderr
    assert result.stdout.startswith("MANUAL:")
    assert not list(repo.glob("*.session.log"))


def test_handoff_session_from_a_worktree_resolves_through_the_shared_agents(tmp_path):
    main, wt = repo_with_worktree(tmp_path, track_conventions=True)
    handoff = main / ".agents/artifacts/feat/handoffs/h.org"
    handoff.parent.mkdir()
    handoff.write_text("x")
    run("artifact-dir", cwd=wt)
    env = fake_opencode_env(tmp_path)
    result = run_env(
        "handoff-session",
        ".agents/artifacts/feat/handoffs/h.org",
        "next",
        cwd=wt,
        env=env,
    )
    assert result.returncode == 0, result.stderr
    call = wait_for(tmp_path / "call.json")
    assert call["argv"][call["argv"].index("--title") + 1] == "feat: next"
    assert str(handoff.resolve()) in call["argv"][-1]
    assert call["pwd"] == str(wt.resolve())


def test_scripts_are_executable():
    for name in [
        "artifact-dir",
        "board-check",
        "fm",
        "handoff-session",
        "md2org",
        "org-check",
        "slug",
    ]:
        assert shutil.which(name, path=str(BIN)), name


# ── org-check: acceptance-criteria schema ─────────────────────────────

PLAN_WITH_ACS = """#+TITLE: Plan: x

** Acceptance Criteria
- [ ] AC1: first criterion
- [ ] AC2 (D4): second criterion
"""

BOARD_SLICE = """* TODO Slice {n}: Title {n}
:PROPERTIES:
:SLICE: {n}
:MODE: afk
:BLOCKS:
:BLOCKED_BY:
{acs}:COMMIT:
:END:
Description.
"""


def write_board(folder, *acs_lines, keywords=""):
    body = "#+TITLE: Board: x\n#+TODO: TODO DOING | DONE SKIPPED\n" + keywords + "\n"
    for n, acs in enumerate(acs_lines, start=1):
        body += BOARD_SLICE.format(n=n, acs=acs)
    board = folder / "board.org"
    board.write_text(body)
    return board


def test_org_check_fails_a_board_slice_without_acs_when_the_plan_defines_acs(tmp_path):
    (tmp_path / "plan.org").write_text(PLAN_WITH_ACS)
    board = write_board(tmp_path, ":ACS: AC1\n", "", ":ACS:\n")
    result = run("org-check", board)
    assert result.returncode == 1
    assert "Slice 1" not in result.stdout
    assert f"{board}:" in result.stdout
    assert "Slice 2" in result.stdout and "Slice 3" in result.stdout
    assert ":ACS:" in result.stdout


def test_org_check_passes_a_board_whose_slices_all_carry_acs(tmp_path):
    (tmp_path / "plan.org").write_text(PLAN_WITH_ACS)
    board = write_board(
        tmp_path,
        ":ACS: AC1\n",
        ":ACS: AC1 AC2\n",
        keywords="#+SUITE_SECONDS: 12\n#+CHECKS_PASSED_TREE: 4b825dc642cb6eb9a060e54bf8d69288fbee4904\n",
    )
    result = run("org-check", board)
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize(
    "plan", [None, "#+TITLE: Plan: x\n\n** Acceptance Criteria\n- [ ] a criterion\n"]
)
def test_org_check_does_not_require_acs_without_numbered_plan_criteria(tmp_path, plan):
    if plan is not None:
        (tmp_path / "plan.org").write_text(plan)
    board = write_board(tmp_path, "")
    assert run("org-check", board).returncode == 0


def test_org_check_accepts_review_keywords(tmp_path):
    review = tmp_path / "review.org"
    review.write_text(
        "#+TITLE: Review\n#+REVIEWED_HEAD: abc\n#+STATUS: clean\n#+CHECKS: pass\n"
        "#+RISK: escalate\n#+RISK_REASON: touches auth\n\n* Summary\nFine.\n"
    )
    assert run("org-check", review).returncode == 0


def test_org_check_detects_criteria_numbered_in_an_ml_table(tmp_path):
    (tmp_path / "plan.org").write_text(
        "** Evaluation Criteria\n| AC | Metric | Threshold |\n|----+--------+-----------|\n| AC1 | AUC | 0.85 |\n"
    )
    assert run("org-check", write_board(tmp_path, "")).returncode == 1


def test_org_check_ignores_criteria_mentioned_in_prose(tmp_path):
    (tmp_path / "plan.org").write_text("- AC1 is delivered later\n")
    assert run("org-check", write_board(tmp_path, "")).returncode == 0


# ── fm ─────────────────────────────────────────────────────────────────


def test_fm_set_creates_frontmatter_and_get_round_trips(tmp_path):
    note = tmp_path / "note.md"
    note.write_text("# Heading\n\nBody.\n")
    result = run("fm", "set", note, "ticket", "PROJ-42")
    assert result.returncode == 0, result.stderr
    assert note.read_text() == "---\nticket: PROJ-42\n---\n# Heading\n\nBody.\n"
    got = run("fm", "get", note, "ticket")
    assert got.returncode == 0
    assert got.stdout == "PROJ-42\n"


def test_fm_set_updates_one_key_and_leaves_fields_and_body_untouched(tmp_path):
    note = tmp_path / "note.md"
    note.write_text("---\nticket: PROJ-1\nparent: old\n---\nbody\nmore\n")
    result = run("fm", "set", note, "ticket", "PROJ-2")
    assert result.returncode == 0, result.stderr
    assert note.read_text() == "---\nticket: PROJ-2\nparent: old\n---\nbody\nmore\n"


def test_fm_set_omits_an_empty_value(tmp_path):
    note = tmp_path / "note.md"
    note.write_text("---\nticket: PROJ-1\nparent: p\n---\nbody\n")
    result = run("fm", "set", note, "parent", "")
    assert result.returncode == 0, result.stderr
    assert note.read_text() == "---\nticket: PROJ-1\n---\nbody\n"
    assert run("fm", "get", note, "parent").returncode == 1


def test_fm_set_drops_frontmatter_when_no_key_remains(tmp_path):
    note = tmp_path / "note.md"
    note.write_text("---\nticket: PROJ-1\n---\nbody\n")
    result = run("fm", "set", note, "ticket", "")
    assert result.returncode == 0, result.stderr
    assert note.read_text() == "body\n"


def test_fm_set_empty_value_on_missing_key_is_a_noop(tmp_path):
    note = tmp_path / "note.md"
    note.write_text("body\n")
    assert run("fm", "set", note, "parent", "").returncode == 0
    assert note.read_text() == "body\n"


def test_fm_get_missing_key_exits_1_without_output(tmp_path):
    note = tmp_path / "note.md"
    note.write_text("---\nticket: PROJ-1\n---\nbody\n")
    result = run("fm", "get", note, "parent")
    assert result.returncode == 1
    assert result.stdout == ""


def test_fm_keys_lists_the_frontmatter_keys_in_order(tmp_path):
    note = tmp_path / "note.md"
    note.write_text("---\nticket: PROJ-1\nparent: p\n---\nbody\n")
    result = run("fm", "keys", note)
    assert result.returncode == 0
    assert result.stdout == "ticket\nparent\n"


def test_fm_keys_without_frontmatter_prints_nothing(tmp_path):
    note = tmp_path / "note.md"
    note.write_text("body\n")
    result = run("fm", "keys", note)
    assert result.returncode == 0
    assert result.stdout == ""


@pytest.mark.parametrize("cmd", [("get", "ticket"), ("set", "ticket", "X"), ("keys",)])
def test_fm_missing_file_fails(tmp_path, cmd):
    note = tmp_path / "absent.md"
    result = run("fm", cmd[0], note, *cmd[1:])
    assert result.returncode == 2
    assert result.stderr
    assert not note.exists()


@pytest.mark.parametrize("cmd", [("get", "ticket"), ("set", "ticket", "X"), ("keys",)])
def test_fm_unclosed_frontmatter_fails_and_leaves_the_file_unchanged(tmp_path, cmd):
    note = tmp_path / "note.md"
    note.write_text("---\nticket: PROJ-1\nbody\n")
    result = run("fm", cmd[0], note, *cmd[1:])
    assert result.returncode == 2
    assert "unclosed frontmatter" in result.stderr
    assert note.read_text() == "---\nticket: PROJ-1\nbody\n"


def test_fm_round_trips_a_value_with_a_colon(tmp_path):
    note = tmp_path / "note.md"
    note.write_text("body\n")
    assert run("fm", "set", note, "title", "Plan: thing").returncode == 0
    got = run("fm", "get", note, "title")
    assert got.returncode == 0
    assert got.stdout == "Plan: thing\n"


# ── board-check ────────────────────────────────────────────────────────

VALID_BOARD_MD = """---
ticket: PROJ-1
---

# Board: Test

## Slice 1: First
- status: TODO
- mode: afk
- blocks: 2
- blocked_by:
- acs: AC1
- commit:

What slice 1 delivers.

## Slice 2: Second
- status: DONE
- mode: hitl
- blocks:
- blocked_by: 1
- acs: AC2
- commit: abc1234
"""

BOARD_MD_SLICE = """## Slice {n}: Title {n}
- status: {status}
- mode: afk
- blocks: {blocks}
- blocked_by:
- acs: {acs}
- commit:
"""


def write_board_md(folder, slices, plan=None):
    body = "# Board: Test\n\n"
    for n, fields in enumerate(slices, start=1):
        values = {"status": "TODO", "blocks": "", "acs": f"AC{n}"}
        values.update(fields)
        body += BOARD_MD_SLICE.format(n=n, **values)
    board = folder / "board.md"
    board.write_text(body)
    if plan is not None:
        (folder / "plan.md").write_text(plan)
    return board


def test_board_check_accepts_a_valid_board(tmp_path):
    board = tmp_path / "board.md"
    board.write_text(VALID_BOARD_MD)
    result = run("board-check", board)
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize(
    "key", ["status", "mode", "blocks", "blocked_by", "acs", "commit"]
)
def test_board_check_flags_a_missing_key(tmp_path, key):
    board = write_board_md(tmp_path, [{}])
    lines = [l for l in board.read_text().splitlines() if not l.startswith(f"- {key}:")]
    board.write_text("\n".join(lines) + "\n")
    result = run("board-check", board)
    assert result.returncode == 1
    assert f"{board}:3:" in result.stdout
    assert key in result.stdout


def test_board_check_flags_a_bad_status(tmp_path):
    board = write_board_md(tmp_path, [{"status": "STARTED"}])
    result = run("board-check", board)
    assert result.returncode == 1
    assert f"{board}:4:" in result.stdout
    assert "status" in result.stdout


@pytest.mark.parametrize("key", ["blocks", "blocked_by"])
def test_board_check_flags_non_numeric_blocks(tmp_path, key):
    board = write_board_md(tmp_path, [{key: "two"}] if key == "blocks" else [{}])
    if key == "blocked_by":
        board.write_text(
            board.read_text().replace("- blocked_by:", "- blocked_by: one")
        )
    result = run("board-check", board)
    assert result.returncode == 1
    assert f"{board}:" in result.stdout
    assert key in result.stdout


def test_board_check_flags_a_slice_numbering_gap(tmp_path):
    board = write_board_md(tmp_path, [{}, {}])
    board.write_text(board.read_text().replace("## Slice 2:", "## Slice 3:"))
    result = run("board-check", board)
    assert result.returncode == 1
    assert f"{board}:10:" in result.stdout
    assert "Slice 2" in result.stdout or "numbering" in result.stdout


PLAN_MD_WITH_ACS = """# Plan: x

## Acceptance Criteria
- [ ] AC1: first criterion
- [ ] AC2: second criterion
"""


def test_board_check_requires_acs_when_the_plan_numbers_criteria(tmp_path):
    board = write_board_md(tmp_path, [{"acs": ""}], plan=PLAN_MD_WITH_ACS)
    result = run("board-check", board)
    assert result.returncode == 1
    assert f"{board}:" in result.stdout
    assert "acs" in result.stdout


@pytest.mark.parametrize(
    "plan", [None, "# Plan: x\n\n## Acceptance Criteria\n- [ ] a criterion\n"]
)
def test_board_check_does_not_require_acs_without_numbered_plan_criteria(
    tmp_path, plan
):
    board = write_board_md(tmp_path, [{"acs": ""}], plan=plan)
    assert run("board-check", board).returncode == 0


def test_board_check_flags_a_duplicate_key(tmp_path):
    board = write_board_md(tmp_path, [{}])
    board.write_text(
        board.read_text().replace(
            "- status: TODO\n", "- status: TODO\n- status: DONE\n"
        )
    )
    result = run("board-check", board)
    assert result.returncode == 1
    assert "duplicate" in result.stdout and "status" in result.stdout


def test_board_check_flags_a_malformed_slice_heading(tmp_path):
    board = write_board_md(tmp_path, [{}])
    board.write_text(board.read_text().replace("## Slice 1: Title 1", "## Slice 1"))
    result = run("board-check", board)
    assert result.returncode == 1
    assert "malformed" in result.stdout


def test_board_check_missing_file_exits_2(tmp_path):
    result = run("board-check", tmp_path / "absent.md")
    assert result.returncode == 2
