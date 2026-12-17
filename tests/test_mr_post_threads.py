"""bin/mr-post-threads against a stub glab on PATH — nothing reaches GitLab."""

import json
import os
import subprocess
import textwrap
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "bin" / "mr-post-threads"

DIFF = textwrap.dedent("""\
    @@ -10,4 +10,5 @@ def f():
     context_a
    -removed_b
    +added_b
    +added_c
     context_d
""")
# old: 10 context_a, 11 removed_b, 12 context_d
# new: 10 context_a, 11 added_b, 12 added_c, 13 context_d

MR = {
    "web_url": "https://gitlab.example.com/g/p/-/merge_requests/7",
    "diff_refs": {"base_sha": "b" * 40, "head_sha": "h" * 40, "start_sha": "s" * 40},
}
DIFFS = [{"old_path": "app/x.py", "new_path": "app/x.py", "diff": DIFF}]

STUB = r"""#!/usr/bin/env python3
import json, os, sys
d = os.environ["STUB_DIR"]
args = sys.argv[1:]
data = sys.stdin.read() if "--input" in args else ""
with open(os.path.join(d, "calls.jsonl"), "a") as log:
    log.write(json.dumps({"args": args, "stdin": data}) + "\n")
path = [a for a in args if a.startswith("projects/")][0]
if "POST" in args:
    n = sum(1 for _ in open(os.path.join(d, "calls.jsonl")))
    print(json.dumps({"id": "d%d" % n, "notes": [{"id": 1000 + n}]}))
elif path.endswith("/diffs"):
    pages = os.path.join(d, "diffs.pages")
    print(open(pages).read() if os.path.exists(pages) else open(os.path.join(d, "diffs.json")).read())
elif path.endswith("/discussions"):
    print(open(os.path.join(d, "discussions.json")).read())
else:
    print(open(os.path.join(d, "mr.json")).read())
"""


@pytest.fixture
def env(tmp_path):
    stub_dir = tmp_path / "stub"
    bin_dir = tmp_path / "bin"
    stub_dir.mkdir()
    bin_dir.mkdir()
    glab = bin_dir / "glab"
    glab.write_text(STUB)
    glab.chmod(0o755)
    (stub_dir / "mr.json").write_text(json.dumps(MR))
    (stub_dir / "diffs.json").write_text(json.dumps(DIFFS))
    (stub_dir / "discussions.json").write_text("[]")
    return {
        "tmp": tmp_path,
        "stub": stub_dir,
        "env": {
            **os.environ,
            "STUB_DIR": str(stub_dir),
            "PATH": f"{bin_dir}:{os.environ['PATH']}",
        },
    }


def comments(env, text):
    f = env["tmp"] / "mr-comments.md"
    f.write_text(text)
    return f


def run(env, *args):
    return subprocess.run(
        [str(SCRIPT), *map(str, args)], env=env["env"], capture_output=True, text=True
    )


def posts(env):
    log = env["stub"] / "calls.jsonl"
    calls = (
        [json.loads(l) for l in log.read_text().splitlines()] if log.exists() else []
    )
    return [json.loads(c["stdin"]) for c in calls if "POST" in c["args"]]


def test_posts_an_added_line_as_an_inline_thread(env):
    f = comments(
        env,
        "# Review of !7\nPreamble the poster ignores.\n\n## app/x.py:11 new\nWhy is this added?\n",
    )
    result = run(env, "7", "--file", f)
    assert result.returncode == 0, result.stderr
    [body] = posts(env)
    assert body["body"] == "Why is this added?"
    pos = body["position"]
    assert pos["position_type"] == "text"
    assert (pos["base_sha"], pos["head_sha"], pos["start_sha"]) == (
        "b" * 40,
        "h" * 40,
        "s" * 40,
    )
    assert pos["new_path"] == pos["old_path"] == "app/x.py"
    assert pos["new_line"] == 11 and "old_line" not in pos
    assert f"{MR['web_url']}#note_" in result.stdout


def test_context_line_carries_both_line_numbers(env):
    f = comments(env, "## app/x.py:13 new\nContext.\n")
    run(env, "7", "--file", f)
    pos = posts(env)[0]["position"]
    assert pos["new_line"] == 13 and pos["old_line"] == 12


def test_removed_line_posts_on_the_old_side(env):
    f = comments(env, "## app/x.py:11 old\nWhy remove this?\n")
    run(env, "7", "--file", f)
    pos = posts(env)[0]["position"]
    assert pos["old_line"] == 11 and "new_line" not in pos


def test_line_outside_the_diff_is_rejected_before_posting(env):
    f = comments(
        env,
        "## app/x.py:11 new\nFine line.\n\n## app/x.py:99 new\nFar away.\n\n## app/missing.py:1 new\nNot in the MR.\n",
    )
    result = run(env, "7", "--file", f)
    assert result.returncode == 1
    assert "app/x.py:99" in result.stderr and "app/missing.py:1" in result.stderr
    assert posts(env) == []


def test_general_section_posts_without_position(env):
    f = comments(env, "## general\nOverall this looks good.\n")
    run(env, "7", "--file", f)
    [body] = posts(env)
    assert body == {"body": "Overall this looks good."}


def test_skips_a_comment_already_posted(env):
    (env["stub"] / "discussions.json").write_text(
        json.dumps(
            [
                {
                    "notes": [
                        {
                            "body": "Why is this added?",
                            "position": {"new_path": "app/x.py", "new_line": 11},
                        }
                    ]
                }
            ]
        )
    )
    f = comments(
        env, "## app/x.py:11 new\nWhy is this added?\n\n## app/x.py:12 new\nAnd this?\n"
    )
    result = run(env, "7", "--file", f)
    assert [b["body"] for b in posts(env)] == ["And this?"]
    assert "skip" in result.stdout.lower()


def test_dry_run_posts_nothing(env):
    f = comments(env, "## app/x.py:11 new\nWhy?\n\n## general\nOverall.\n")
    result = run(env, "7", "--file", f, "--dry-run")
    assert result.returncode == 0, result.stderr
    assert posts(env) == []
    assert "inline" in result.stdout and "general" in result.stdout


def test_dry_run_rejects_an_out_of_diff_inline_comment(env):
    f = comments(env, "## app/x.py:99 new\nFar.\n")
    result = run(env, "7", "--file", f, "--dry-run")
    assert result.returncode == 1
    assert posts(env) == []


@pytest.mark.parametrize(
    "text",
    ["## app/x.py:11 sideways\nx\n", "## app/x.py new\nx\n", "## app/x.py:11 new\n\n"],
)
def test_rejects_malformed_comments_before_posting(env, text):
    f = comments(env, "## app/x.py:12 new\nFine.\n\n" + text)
    result = run(env, "7", "--file", f)
    assert result.returncode == 2
    assert posts(env) == []


def test_missing_file_exits_2(env):
    assert run(env, "7", "--file", env["tmp"] / "nope.md").returncode == 2


def test_flattens_paginated_diff_pages(env):
    other = {
        "old_path": "lib/y.py",
        "new_path": "lib/y.py",
        "diff": "@@ -1,1 +1,2 @@\n a\n+b\n",
    }
    (env["stub"] / "diffs.pages").write_text(
        json.dumps(DIFFS) + "\n" + json.dumps([other]) + "\n"
    )
    f = comments(env, "## lib/y.py:2 new\nOn page two.\n")
    run(env, "7", "--file", f)
    assert posts(env)[0]["position"]["new_path"] == "lib/y.py"


def test_rename_matches_new_and_old_paths_by_side(env):
    renamed = {
        "old_path": "app/old.py",
        "new_path": "app/x.py",
        "diff": "@@ -1,2 +1,2 @@\n keep\n-gone\n+here\n",
    }
    modified = {
        "old_path": "app/x.py",
        "new_path": "app/z.py",
        "diff": "@@ -5,1 +5,1 @@\n-was\n+now\n",
    }
    (env["stub"] / "diffs.json").write_text(json.dumps([modified, renamed]))
    f = comments(env, "## app/x.py:2 new\nNew side.\n\n## app/x.py:5 old\nOld side.\n")
    run(env, "7", "--file", f)
    new_pos, old_pos = (b["position"] for b in posts(env))
    assert (new_pos["old_path"], new_pos["new_path"], new_pos["new_line"]) == (
        "app/old.py",
        "app/x.py",
        2,
    )
    assert (old_pos["old_path"], old_pos["new_path"], old_pos["old_line"]) == (
        "app/x.py",
        "app/z.py",
        5,
    )


def test_deleted_file_and_no_newline_marker(env):
    deleted = {
        "old_path": "app/dead.py",
        "new_path": "app/dead.py",
        "deleted_file": True,
        "diff": "@@ -1,2 +0,0 @@\n-a\n-b\n\\ No newline at end of file\n",
    }
    tail = {
        "old_path": "app/t.py",
        "new_path": "app/t.py",
        "diff": "@@ -1,1 +1,2 @@\n-x\n\\ No newline at end of file\n+x\n+y\n",
    }
    (env["stub"] / "diffs.json").write_text(json.dumps([deleted, tail]))
    f = comments(env, "## app/dead.py:2 old\nWhy delete?\n\n## app/t.py:2 new\nTail.\n")
    run(env, "7", "--file", f)
    dead, t = (b["position"] for b in posts(env))
    assert dead["old_line"] == 2 and "new_line" not in dead
    assert t["new_line"] == 2 and "old_line" not in t


def test_unexpected_gitlab_shape_fails_cleanly_before_posting(env):
    (env["stub"] / "mr.json").write_text("{}")
    f = comments(env, "## app/x.py:11 new\nWhy?\n")
    result = run(env, "7", "--file", f)
    assert result.returncode == 1
    assert "Traceback" not in result.stderr and posts(env) == []


def test_non_numeric_mr_exits_2(env):
    f = comments(env, "## general\nHi.\n")
    assert run(env, "abc", "--file", f).returncode == 2
