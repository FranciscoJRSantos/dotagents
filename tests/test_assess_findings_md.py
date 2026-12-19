"""Tests for skills/assess/findings_md.py: write, parse, check, owners, verification."""

import os
import pytest
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HERE = ROOT / "skills" / "assess"
sys.path.insert(0, str(HERE))

import findings_md  # noqa: E402


def finding(id="r-01", **kw):
    base = {
        "id": id,
        "title": "God file in routes",
        "repo": "r",
        "path": "app/routes.py",
        "lines": "10-90",
        "kind": "debt",
        "tags": ["maintainability"],
        "rule": "Hotspot god file",
        "impact": 4,
        "interest": 3,
        "effort": 2,
        "confidence": 85,
        "claim": "routes.py mixes five responsibilities.",
        "evidence": "`app/routes.py:10` defines auth, billing and export handlers.",
        "proposal": "Split by resource.",
        "triage": "NEW",
        "owner": "Ana",
    }
    base.update(kw)
    return base


def test_round_trip(tmp_path):
    path = tmp_path / "findings.md"
    original = [
        finding("r-01"),
        finding("r-02", tags=["security", "phi"], triage="ACCEPTED"),
    ]

    findings_md.write(original, path)
    parsed = findings_md.parse(path)

    assert [p["id"] for p in parsed] == ["r-01", "r-02"]
    assert parsed[1]["tags"] == ["security", "phi"]
    assert parsed[1]["triage"] == "ACCEPTED"
    assert parsed[0]["impact"] == 4
    assert parsed[0]["owner"] == "Ana"
    assert parsed[0]["claim"] == original[0]["claim"]
    assert parsed[0]["title"] == "God file in routes"


def test_written_file_has_frontmatter_and_one_heading_per_finding(tmp_path):
    path = tmp_path / "findings.md"
    findings_md.write([finding("r-01"), finding("r-02")], path)
    text = path.read_text()

    assert text.startswith("---\n")
    assert "title: Findings" in text and "created: " in text
    assert text.count("\n## ") == 2
    assert text.count("- triage: NEW") == 2
    assert ":PROPERTIES:" not in text and "#+TODO" not in text  # no Org left


def test_written_file_has_no_org_headings_or_property_drawers(tmp_path):
    path = tmp_path / "findings.md"
    findings_md.write([finding()], path)
    text = path.read_text()

    for gone in ("#+", ":END:", ":ID:", "- Claim ::"):
        assert gone not in text, gone


def test_write_keeps_integer_zero_confidence(tmp_path):
    path = tmp_path / "findings.md"

    findings_md.write([finding("r-01", confidence=0)], path)

    assert "- confidence: 0" in path.read_text()
    assert findings_md.parse(path)[0]["confidence"] == 0


def test_check_flags_new_left_over(tmp_path):
    path = tmp_path / "f.md"
    findings_md.write(
        [finding("r-01", triage="ACCEPTED"), finding("r-02", triage="NEW")], path
    )

    errors = findings_md.check(path)

    assert len(errors) == 1
    assert "r-02" in errors[0] and "NEW" in errors[0]


def test_check_flags_rejected_without_reason(tmp_path):
    path = tmp_path / "f.md"
    findings_md.write([finding("r-01", triage="REJECTED")], path)

    errors = findings_md.check(path)

    assert len(errors) == 1
    assert "r-01" in errors[0] and "reason" in errors[0].lower()


def test_check_accepts_rejected_with_reason(tmp_path):
    path = tmp_path / "f.md"
    findings_md.write(
        [finding("r-01", triage="REJECTED", reason="Intentional, see ADR 4")], path
    )

    assert findings_md.check(path) == []


def test_check_clean_summary(tmp_path):
    path = tmp_path / "f.md"
    findings_md.write(
        [
            finding("a", triage="ACCEPTED"),
            finding("b", triage="EDITED"),
            finding("c", triage="REJECTED", reason="no"),
        ],
        path,
    )

    assert findings_md.check(path) == []
    assert findings_md.summary(path) == {"ACCEPTED": 1, "EDITED": 1, "REJECTED": 1}


def test_cli_check_exit_codes(tmp_path):
    bad = tmp_path / "bad.md"
    good = tmp_path / "good.md"
    findings_md.write([finding(triage="NEW")], bad)
    findings_md.write([finding(triage="ACCEPTED")], good)

    run = lambda p: subprocess.run(  # noqa: E731
        [sys.executable, "-I", str(HERE / "findings_md.py"), "check", str(p)],
        capture_output=True,
        text=True,
    )

    assert run(bad).returncode == 1
    ok = run(good)
    assert ok.returncode == 0
    assert "ACCEPTED" in ok.stdout


def test_parse_survey_findings_markdown(tmp_path):
    survey = tmp_path / "s.md"
    survey.write_text(
        "---\ntitle: Survey: r\ncreated: 2026-12-19T00:00:00Z\nrepo: r\n---\n\n"
        "# Survey: r\n\n## Summary\nok\n\n## Findings\n\n"
        "### Swallowed errors in worker\n\n"
        "- id: r-01\n- repo: r\n- path: w.py\n- lines: 3-9\n- kind: debt\n"
        "- tags: reliability\n- rule: Swallowed errors\n- impact: 3\n- interest: 2\n"
        "- effort: 1\n- confidence: 70\n"
        "- claim: Errors are ignored.\n- evidence: `w.py:3` bare except\n"
        "- proposal: Log and raise.\n\n"
        "## Interface sheet\n\n### Exposes\n- `GET /x` — `a.py:1`\n"
    )

    parsed = findings_md.parse(survey)

    assert len(parsed) == 1
    assert parsed[0]["title"] == "Swallowed errors in worker"
    assert parsed[0]["effort"] == 1
    assert parsed[0]["tags"] == ["reliability"]
    assert parsed[0]["claim"] == "Errors are ignored."
    assert parsed[0]["evidence"] == "`w.py:3` bare except"
    assert parsed[0]["proposal"] == "Log and raise."
    assert parsed[0]["triage"] == "NEW"


def test_owners_returns_most_frequent_author_for_paths(tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()

    def commit(author, name):
        env = {
            **os.environ,
            "GIT_AUTHOR_NAME": author,
            "GIT_AUTHOR_EMAIL": "a@e.c",
            "GIT_COMMITTER_NAME": author,
            "GIT_COMMITTER_EMAIL": "a@e.c",
        }
        (repo / name).write_text(str(os.urandom(4)))
        subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True, env=env)
        subprocess.run(
            ["git", "-C", str(repo), "commit", "-qm", "c"], check=True, env=env
        )

    subprocess.run(["git", "-C", str(repo), "init", "-q", "-b", "main"], check=True)
    commit("Ana", "a.py")
    commit("Bruno", "a.py")
    commit("Bruno", "a.py")
    commit("Ana", "other.py")

    assert findings_md.owners(repo, ["a.py"]) == "Bruno"
    assert findings_md.owners(repo, ["missing.py"]) == ""


def test_apply_verification_buckets_and_updates_confidence(tmp_path):
    ver = tmp_path / "verification.md"
    ver.write_text(
        "---\ntitle: Verification\ncreated: 2026-12-19T00:00:00Z\n---\n\n"
        "## r-01\n- confidence: 90\n- verdict: real\n\nconfirmed\n\n"
        "## r-02\n- confidence: 60\n- verdict: real\n\nunsure\n\n"
        "## r-03\n- confidence: 20\n- verdict: mismatch\n\ncode differs\n\n"
        "## r-04\n- confidence: 95\n- verdict: intentional\n\nADR 4\n"
    )
    items = [finding(f"r-0{i}", confidence=50) for i in range(1, 5)]

    buckets = findings_md.apply_verification(items, ver)

    assert [x["id"] for x in buckets["kept"]] == ["r-01"]
    assert buckets["kept"][0]["confidence"] == 90
    assert [x["id"] for x in buckets["open"]] == ["r-02"]
    assert [x["id"] for x in buckets["dropped"]] == ["r-03"]
    assert [x["id"] for x in buckets["fine"]] == ["r-04"]


def test_apply_verification_unverified_finding_is_dropped(tmp_path):
    ver = tmp_path / "verification.md"
    ver.write_text("---\ntitle: Verification\n---\n")

    buckets = findings_md.apply_verification([finding("r-09")], ver)

    assert [x["id"] for x in buckets["dropped"]] == ["r-09"]


def test_apply_verification_malformed_confidence_drops_without_raising(tmp_path):
    ver = tmp_path / "verification.md"
    ver.write_text(
        "---\ntitle: Verification\n---\n\n"
        "## r-01\n- verdict: real\n\n"
        "## r-02\n- confidence: high\n- verdict: real\n\n"
        "## r-03\n- confidence:\n- verdict: real\n"
    )
    items = [finding(f"r-0{i}") for i in (1, 2, 3)]

    buckets = findings_md.apply_verification(items, ver)

    assert [x["id"] for x in buckets["dropped"]] == ["r-01", "r-02", "r-03"]


def _run_cli(*args):
    return subprocess.run(
        [sys.executable, "-I", str(HERE / "findings_md.py"), *args],
        capture_output=True,
        text=True,
    )


def _empty_run(tmp_path):
    run = tmp_path / "run"
    (run / "surveys").mkdir(parents=True)
    (run / "surveys" / "r.md").write_text("## Findings\n")
    (run / "verification.md").write_text("---\ntitle: Verification\n---\n")
    return run


def test_cli_build_rejects_prev_without_a_value(tmp_path):
    run = _empty_run(tmp_path)

    proc = _run_cli("build", str(run), "--prev")

    assert proc.returncode != 0
    assert "Traceback" not in proc.stderr
    assert "--prev" in proc.stderr


def test_cli_build_rejects_repo_arg_without_equals(tmp_path):
    run = _empty_run(tmp_path)

    proc = _run_cli("build", str(run), "api")

    assert proc.returncode != 0
    assert "Traceback" not in proc.stderr
    assert "repo=path" in proc.stderr


def _survey(repo, n, **extra):
    props = {
        "id": f"{repo}-{n:02d}",
        "repo": repo,
        "path": "a.py",
        "lines": "1-2",
        "kind": "debt",
        "tags": "security" if n == 1 else "maintainability",
        "rule": "x",
        "impact": 4,
        "interest": 3,
        "effort": 1 + n,
        "confidence": 70,
    }
    props.update(extra)
    fields = "\n".join(f"- {k}: {v}" for k, v in props.items())
    return (
        f"### Title {repo} {n}\n\n{fields}\n"
        "- claim: c\n- evidence: `a.py:1` e\n- proposal: p\n\n"
    )


def test_build_writes_ranked_findings_md(tmp_path):
    run = tmp_path / "run"
    (run / "surveys").mkdir(parents=True)
    (run / "surveys" / "r.md").write_text(
        "---\ntitle: Survey: r\n---\n\n## Findings\n"
        + _survey("r", 1)
        + _survey("r", 2)
        + _survey("r", 3)
    )
    (run / "verification.md").write_text(
        "---\ntitle: Verification\n---\n\n"
        "## r-01\n- confidence: 90\n- verdict: real\n\n"
        "## r-02\n- confidence: 65\n- verdict: real\n\n"
        "## r-03\n- confidence: 30\n- verdict: mismatch\n\n"
    )

    counts = findings_md.build(str(run), {})

    assert counts["kept"] == 1 and counts["open"] == 1 and counts["dropped"] == 1
    parsed = findings_md.parse(run / "findings.md")
    assert [p["id"] for p in parsed] == ["r-01"]
    assert parsed[0]["triage"] == "NEW" and parsed[0]["top5"] == "yes"
    text = (run / "findings.md").read_text()
    assert "r-02" in text  # under Open questions
    assert "## Open questions" in text and "## Looks bad but is fine" in text
    assert (run / "findings.md").read_text().startswith("---\n")


def test_claims_exposes_only_claim_and_evidence(tmp_path):
    survey = tmp_path / "s.md"
    survey.write_text("## Findings\n" + _survey("r", 1, confidence=99))

    out = findings_md.claims([survey])

    assert out == [{"id": "r-01", "repo": "r", "claim": "c", "evidence": "`a.py:1` e"}]


def test_build_skips_malformed_findings_and_reports_them(tmp_path):
    run = tmp_path / "run"
    (run / "surveys").mkdir(parents=True)
    (run / "surveys" / "r.md").write_text(
        "## Findings\n"
        + _survey("r", 1)
        + _survey("r", 2, effort=0)
        + _survey("r", 3, impact="high")
    )
    (run / "verification.md").write_text(
        "---\ntitle: Verification\n---\n"
        + "".join(
            f"## r-0{i}\n- confidence: 90\n- verdict: real\n\n" for i in (1, 2, 3)
        )
    )

    counts = findings_md.build(str(run), {})

    assert [p["id"] for p in findings_md.parse(run / "findings.md")] == ["r-01"]
    assert len(counts["malformed"]) == 2
    assert any("r-02" in m and "effort" in m for m in counts["malformed"])


def test_build_rejects_duplicate_ids_across_surveys(tmp_path):
    run = tmp_path / "run"
    (run / "surveys").mkdir(parents=True)
    for name in ("a", "b"):
        (run / "surveys" / f"{name}.md").write_text("## Findings\n" + _survey("r", 1))
    (run / "verification.md").write_text("---\ntitle: Verification\n---\n")

    with pytest.raises(ValueError, match="r-01"):
        findings_md.build(str(run), {})


def _read(rel):
    return (ROOT / rel).read_text()


def test_assess_skill_and_agents_write_markdown_artifacts():
    for rel in (
        "skills/assess/SKILL.md",
        "agents/assess-surveyor.md",
        "agents/assess-verifier.md",
        "skills/assess/finding-schema.md",
    ):
        text = _read(rel)
        for gone in (".org", "md2org", "org-check"):
            assert gone not in text, (rel, gone)

    assess = _read("skills/assess/SKILL.md")
    for name in (
        "preflight.md",
        "surveys/<repo>.md",
        "findings.md",
        "verification.md",
        "cross-repo.md",
        "log-check.md",
        "changes.md",
        "published.md",
        "findings_md.py",
        "STATE.md",
        "fm set",
    ):
        assert name in assess, name

    surveyor = _read("agents/assess-surveyor.md")
    for needle in ("surveys/<repo>.md", "## Interface sheet", "fm set", "- id:"):
        assert needle in surveyor, needle

    verifier = _read("agents/assess-verifier.md")
    for needle in ("verification.md", "fm set", "- confidence:", "- verdict:"):
        assert needle in verifier, needle

    schema = _read("skills/assess/finding-schema.md")
    for needle in (
        "findings_md.py",
        "- id:",
        "- impact:",
        "- evidence:",
        "surveys/<repo>.md",
        "## Interface sheet",
    ):
        assert needle in schema, needle


def test_assess_docs_describe_markdown_artifacts():
    agents = _read("AGENTS.md")
    for name in ("preflight.md", "surveys/<repo>.md", "findings.md"):
        assert name in agents, name
    for old in ("preflight.org", "surveys/<repo>.org", "findings.org", "Org TODO"):
        assert old not in agents, old
    readme = _read("README.md")
    assert "surveys/<repo>.md" in readme and "verification.md" in readme
    assert "surveys/<repo>.org" not in readme and "verification.org" not in readme
