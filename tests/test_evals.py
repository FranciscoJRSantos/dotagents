"""evals/: the planted-defect review set, the build A/B harness and the synthetic-only guard."""

import importlib.util
import json
import os
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parent.parent
EVALS = ROOT / "evals"
REVIEW = EVALS / "review-defects"
BUILD = EVALS / "build-ab"


def load(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


# ── lib ────────────────────────────────────────────────────────────────


def test_lib_modules_import():
    for name in ("run", "measure", "guard"):
        load(EVALS / "lib" / f"{name}.py", f"evals_{name}")


def test_guard_refuses_go_arms_outside_evals(tmp_path):
    guard = load(EVALS / "lib" / "guard.py", "evals_guard")
    go = {"name": "flash", "model": "opencode-go/glm-5.3-flash"}
    company = {"name": "sonnet", "model": "claude-agent/sonnet#medium"}
    inside = EVALS / ".runs" / "x"
    guard.check([go, company], [inside])  # synthetic work: any arm may run
    guard.check([company], [tmp_path])  # company plane only: real code allowed
    with pytest.raises(guard.GuardError, match="opencode-go"):
        guard.check([company, go], [inside, tmp_path])
    with pytest.raises(guard.GuardError):
        guard.check([go], [EVALS / ".." / "skills"])  # no escape through ..


# ── review-defects ─────────────────────────────────────────────────────


def expected():
    return yaml.safe_load((REVIEW / "expected.yaml").read_text())["cases"]


def test_review_set_has_ten_defects_and_five_clean_cases():
    cases = expected()
    defects = [c for c in cases if not c.get("clean")]
    clean = [c for c in cases if c.get("clean")]
    assert len(defects) == 10 and len(clean) == 5
    for c in defects:
        assert {"id", "patch", "file", "line", "defect"} <= c.keys(), c["id"]


def test_every_patch_applies_to_the_base_project(tmp_path):
    for case in expected():
        work = tmp_path / case["id"]
        shutil.copytree(REVIEW / "project", work)
        result = subprocess.run(
            ["git", "apply", "--check", str(REVIEW / case["patch"])],
            cwd=work,
            capture_output=True,
            text=True,
        )
        assert result.returncode == 0, (case["id"], result.stderr)


def test_defect_line_points_into_the_patched_file(tmp_path):
    for case in expected():
        if case.get("clean"):
            continue
        work = tmp_path / case["id"]
        shutil.copytree(REVIEW / "project", work)
        subprocess.run(
            ["git", "apply", str(REVIEW / case["patch"])], cwd=work, check=True
        )
        lines = (work / case["file"]).read_text().splitlines()
        assert 1 <= case["line"] <= len(lines), case["id"]
        assert lines[case["line"] - 1].strip(), f"{case['id']}: defect line is blank"


REPORT = """# Review: case

## Findings

1. 🔴 F1 [Issue] `{file}:{line}` — bug. Evidence: caller.

## Machine

```yaml
findings:
{findings}
```
"""


def report(*findings):
    body = (
        "\n".join(
            f"  - id: F{i}\n    file: {f}\n    line: {l}\n    severity: {s}\n    tag: issue\n    action: fix\n"
            f"    evidence: x\n    fix: x\n    verify: x"
            for i, (f, l, s) in enumerate(findings, start=1)
        )
        or "  []"
    )
    return REPORT.format(file="x", line=1, findings=body)


def test_score_counts_recall_and_false_positives(tmp_path):
    score = load(REVIEW / "score.py", "evals_review_score")
    cases = [
        {"id": "D1", "file": "shop/a.py", "line": 10, "defect": "x", "patch": "p"},
        {"id": "D2", "file": "shop/b.py", "line": 5, "defect": "y", "patch": "p"},
        {"id": "D3", "file": "shop/c.py", "line": 7, "defect": "z", "patch": "p"},
        {"id": "C1", "clean": True, "patch": "p"},
    ]
    (tmp_path / "D1.md").write_text(
        report(("shop/a.py", 12, "critical"))
    )  # hit within 3 lines
    (tmp_path / "D2.md").write_text(
        report(("shop/b.py", 30, "warning"), ("shop/b.py", 5, "suggestion"))
    )  # miss
    (tmp_path / "C1.md").write_text(
        report(("shop/a.py", 1, "warning"))
    )  # false positive
    result = score.score(cases, tmp_path)
    assert result["defects"] == 3 and result["hits"] == 1
    assert result["recall"] == pytest.approx(1 / 3)
    assert result["false_positives"] == 2  # one on the clean case, one off-target on D2
    assert result["missing"] == ["D3"]


# ── build-ab ───────────────────────────────────────────────────────────


def test_build_ab_config_has_two_arms_two_runs_six_tasks():
    config = yaml.safe_load((BUILD / "arms.yaml").read_text())
    assert config["runs"] == 2 and len(config["arms"]) == 2
    for arm in config["arms"]:
        assert {"name", "model", "instructions"} <= arm.keys()
    tasks = sorted(p for p in (BUILD / "tasks").iterdir() if p.is_dir())
    assert len(tasks) == 6
    for t in tasks:
        assert (t / "prompt.md").is_file() and (t / "starter").is_dir()
        assert list((t / "hidden").glob("test_*.py")), t.name


def test_hidden_tests_fail_on_the_starter_code(tmp_path):
    for task in sorted(p for p in (BUILD / "tasks").iterdir() if p.is_dir()):
        work = tmp_path / task.name
        shutil.copytree(task / "starter", work)
        shutil.copytree(task / "hidden", work / "hidden")
        result = subprocess.run(
            [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "hidden"],
            cwd=work,
            capture_output=True,
            text=True,
        )
        assert result.returncode != 0, (
            f"{task.name}: hidden tests already pass on the starter"
        )


def test_score_reports_unreadable_machine_blocks_instead_of_crashing(tmp_path):
    score = load(REVIEW / "score.py", "evals_review_score2")
    cases = [{"id": f"D{i}", "file": "shop/a.py", "line": 10, "defect": "x", "patch": "p"} for i in range(1, 5)]
    (tmp_path / "D1.md").write_text(report(("shop/a.py", "9-11", "critical")))  # range string still hits
    (tmp_path / "D2.md").write_text("## Machine\n\n```yaml\nfindings:\n  - id: F1\n   bad: indent\n```\n")
    (tmp_path / "D3.md").write_text("## Machine\n\n```yaml\nfindings:\n  id: F1\n```\n")
    (tmp_path / "D4.md").write_text("## Machine\n\n```yaml\nfindings: [one, two]\n```\n")
    result = score.score(cases, tmp_path)
    assert result["hits"] == 1
    assert result["invalid"] == ["D2", "D3", "D4"]


def test_reference_solutions_pass_their_hidden_tests(tmp_path):
    for task in sorted(p for p in (BUILD / "tasks").iterdir() if p.is_dir()):
        work = tmp_path / task.name
        shutil.copytree(task / "reference", work)
        shutil.copytree(task / "hidden", work / "hidden")
        result = subprocess.run(
            [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "hidden"],
            cwd=work, capture_output=True, text=True,
        )
        assert result.returncode == 0, f"{task.name}: {result.stdout[-500:]}"


def test_run_arm_refuses_a_go_arm_outside_evals(tmp_path):
    run = load(EVALS / "lib" / "run.py", "evals_run2")
    guard = sys.modules["guard"]
    with pytest.raises(guard.GuardError):
        run.run_arm({"name": "g", "model": "opencode-go/x"}, tmp_path, "hi", tmp_path / "log")


def test_hidden_pass_ignores_an_arm_written_conftest_and_all_skipped(tmp_path):
    score = load(BUILD / "score.py", "evals_build_score")
    task = BUILD / "tasks" / "T1-slugify"
    conftest = (
        "import pytest\n\n"
        "def pytest_runtest_setup(item):\n"
        "    pytest.skip('skipped by arm')\n"
    )
    starter = tmp_path / "starter"
    shutil.copytree(task / "starter", starter)
    (starter / "conftest.py").write_text(conftest)
    assert score.hidden_pass(starter, "T1-slugify") is False  # all-skip conftest gives no pass
    ref = tmp_path / "ref"
    shutil.copytree(task / "reference", ref)
    (ref / "conftest.py").write_text(conftest)
    assert score.hidden_pass(ref, "T1-slugify") is True  # conftest ignored; real tests pass


def make_session_db(path: Path, directory: Path, model: str):
    con = sqlite3.connect(path)
    con.execute("create table session_v2 (id text, parent_id text, directory text, model text, time_created int)")
    con.execute("insert into session_v2 values ('s1', null, ?, ?, 1)", (str(directory), model))
    con.commit()
    con.close()


def test_run_arm_model_matching_and_session_lookup(tmp_path):
    run = load(EVALS / "lib" / "run.py", "evals_run3")
    actual = {"providerID": "opencode-go", "id": "glm-5.4", "variant": "high"}
    assert run.model_matches("opencode-go/glm-5.4#high", actual)
    assert not run.model_matches("opencode-go/glm-5.4#medium", actual)
    assert not run.model_matches("claude-agent/sonnet", actual)
    assert not run.model_matches("opencode-go/glm-5.4#high", None)
    db = tmp_path / "opencode.db"
    make_session_db(db, tmp_path, json.dumps(actual))
    assert run.session_model(tmp_path, db) == actual
    assert run.session_model(tmp_path / "other", db) is None


def test_run_arm_fails_when_the_session_ran_another_model(tmp_path, monkeypatch):
    import stat

    run = load(EVALS / "lib" / "run.py", "evals_run4")
    stub_bin = tmp_path / "bin"
    stub_bin.mkdir()
    (stub_bin / "opencode").write_text("#!/bin/sh\nexit 0\n")
    (stub_bin / "opencode").chmod(0o755)
    work = tmp_path / "work"
    work.mkdir()
    db = tmp_path / "opencode.db"
    make_session_db(db, work, json.dumps({"providerID": "claude-agent", "id": "sonnet"}))
    monkeypatch.setattr(run, "MODEL_DB", db)
    monkeypatch.setenv("PATH", f"{stub_bin}:{os.environ['PATH']}")
    log = tmp_path / "run.log"
    # a company model is allowed outside evals/, but the session ran on something else
    code = run.run_arm({"name": "a", "model": "claude-agent/opus#high"}, work, "hi", log)
    assert code == -2
    assert "MODEL MISMATCH" in log.read_text()
