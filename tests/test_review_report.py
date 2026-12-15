"""The review report: ranked human findings, then a closing Machine YAML block."""

import re
import subprocess
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = ROOT / "tests" / "fixtures" / "review" / "review.md"
REQUIRED = {"id", "file", "line", "severity", "tag", "action", "fix", "verify"}


def to_org(tmp_path):
    out = tmp_path / "review.org"
    result = subprocess.run(
        [str(ROOT / "bin" / "md2org"), str(FIXTURE), str(out),
         "STATUS=has-findings", "CHECKS=pass", "RISK=escalate", "RISK_REASON=touches auth"],
        capture_output=True, text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    return out.read_text()


def machine_block(org: str) -> list[dict]:
    match = re.search(r"^\*+ Machine\n#\+begin_src yaml\n(.*?)^#\+end_src", org, re.M | re.S)
    assert match, "no Machine YAML block"
    return yaml.safe_load(match.group(1))["findings"]


def test_review_report_converts_clean_and_keeps_risk_keywords(tmp_path):
    org = to_org(tmp_path)
    for kw in ("#+STATUS: has-findings", "#+CHECKS: pass", "#+RISK: escalate", "#+RISK_REASON: touches auth"):
        assert kw in org
    assert subprocess.run([str(ROOT / "bin" / "org-check"), str(tmp_path / "review.org")]).returncode == 0


def test_machine_block_closes_the_report_and_parses(tmp_path):
    org = to_org(tmp_path)
    headings = re.findall(r"^\*+ (.+)$", org, re.M)
    assert headings[-1] == "Machine"
    assert headings.index("Findings") < headings.index("Not covered") < headings.index("Machine")
    findings = machine_block(org)
    for f in findings:
        assert REQUIRED <= f.keys(), f
        if f["severity"] in ("critical", "warning"):
            assert f.get("evidence"), f["id"]


def test_human_findings_are_one_line_and_match_machine_ids(tmp_path):
    org = to_org(tmp_path)
    human = org.split("Findings", 1)[1].split("* Not covered", 1)[0]
    assert "#+begin_src" not in human  # no snippets in the human half
    ids = re.findall(r"^\d+\. \S+ (F\d+) ", human, re.M)
    assert ids == [f["id"] for f in machine_block(org)]
