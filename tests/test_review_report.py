"""The review report: ranked human findings, then a closing Machine YAML block."""

import re
import subprocess
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = ROOT / "tests" / "fixtures" / "review" / "review.md"
REQUIRED = {"id", "file", "line", "severity", "tag", "action", "fix", "verify"}


def copy_fixture(tmp_path):
    review = tmp_path / "review.md"
    review.write_text(FIXTURE.read_text())
    return review


def machine_block(md: str) -> list[dict]:
    match = re.search(r"^## Machine\n+```yaml\n(.*?)^```", md, re.M | re.S)
    assert match, "no Machine YAML block"
    return yaml.safe_load(match.group(1))["findings"]


def test_review_report_is_markdown_with_frontmatter_fields_round_tripping(tmp_path):
    review = copy_fixture(tmp_path)
    for key, value in (
        ("reviewed_head", "abc1234"),
        ("status", "has-findings"),
        ("checks", "pass"),
        ("risk", "escalate"),
        ("risk_reason", "touches auth"),
    ):
        set_result = subprocess.run(
            [str(ROOT / "bin" / "fm"), "set", str(review), key, value],
            capture_output=True,
            text=True,
        )
        assert set_result.returncode == 0, set_result.stderr
        got = subprocess.run(
            [str(ROOT / "bin" / "fm"), "get", str(review), key],
            capture_output=True,
            text=True,
        )
        assert got.returncode == 0 and got.stdout.strip() == value
    text = review.read_text()
    assert "#+" not in text  # Markdown body, not Org keywords
    assert len(machine_block(text)) == 3


def test_machine_block_closes_the_report_and_parses(tmp_path):
    md = copy_fixture(tmp_path).read_text()
    headings = re.findall(r"^## (.+)$", md, re.M)
    assert headings[-1] == "Machine"
    assert (
        headings.index("Findings")
        < headings.index("Not covered")
        < headings.index("Machine")
    )
    findings = machine_block(md)
    for f in findings:
        assert REQUIRED <= f.keys(), f
        if f["severity"] in ("critical", "warning"):
            assert f.get("evidence"), f["id"]


def test_human_findings_are_one_line_and_match_machine_ids(tmp_path):
    md = copy_fixture(tmp_path).read_text()
    human = md.split("## Findings", 1)[1].split("## Not covered", 1)[0]
    assert "```" not in human  # no snippets in the human half
    ids = re.findall(r"^\d+\. \S+ (F\d+) ", human, re.M)
    assert ids == [f["id"] for f in machine_block(md)]
