"""Contracts between the workflow skills, the agents and the bin/ scripts they call.

Skills are prompts, so these tests run what can be run (board templates, shell blocks,
script names) and check only the text whose loss would do harm: asking before posting or
pushing, and keeping company code off personal models.
"""

import re
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).parent.parent
CHAIN = ("spec", "arch", "build", "review", "ship", "handoff")
RETIRED_TOOLS = ("md2" + "org", "org" + "-check")


def read(rel: str) -> str:
    return (ROOT / rel).read_text()


def skill(name: str) -> str:
    return read(f"skills/{name}/SKILL.md")


# --- AC1 (D11): create-skill principles ---------------------------------------------


def test_create_skill_drops_unsupported_numbers_and_research_claim():
    for rel in ("skills/create-skill/SKILL.md", "README.md"):
        text = read(rel)
        assert "45%" not in text, rel
        assert "3–5" not in text and "3-5" not in text, rel
        assert "research-backed" not in text, rel


def test_create_skill_names_six_principles():
    text = read("skills/create-skill/SKILL.md")
    head = text.split("\n---\n", 1)[0]
    assert "six principles" in head
    assert "six principles" in read("README.md")


def test_create_skill_principles_rewritten():
    text = read("skills/create-skill/SKILL.md")
    assert "**P5 — Institutional memory**" in text
    p5 = text.split("**P5 — Institutional memory**", 1)[1].split("\n", 1)[0]
    assert "BECAUSE" in p5 and "checkable" in p5
    assert "**P6 — Specialist frame**" in text
    p6 = text.split("**P6 — Specialist frame**", 1)[1].split("\n", 1)[0]
    assert "detection signal" in p6 and "file:line" in p6 and "persona" in p6.lower()
    assert "**P9 — Single agent first**" in text
    p9 = text.split("**P9 — Single agent first**", 1)[1].split("\n", 1)[0]
    assert "won't fit one context" in p9 and "token cost" in p9


# --- what the skills run ----------------------------------------------------------------


@pytest.mark.parametrize("name, slices", [("arch", 2), ("build", 1)])
def test_board_template_passes_board_check(tmp_path, name, slices):
    body = re.search(r"^# Board: <.*?(?=^(?:```|EOF)$)", skill(name), re.M | re.S).group(0)
    assert len(re.findall(r"^## Slice \d+:", body, re.M)) == slices
    board = tmp_path / "board.md"
    board.write_text(body)
    check = [str(ROOT / "bin/board-check"), str(board)]
    result = subprocess.run(check, capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr
    # The criteria are in the board, so a slice that delivers none is caught.
    board.write_text(body.replace("- acs: AC1", "- acs:"))
    assert subprocess.run(check, capture_output=True).returncode == 1


def test_build_sed_blocks_change_only_the_chosen_slice(tmp_path):
    board = tmp_path / "board.md"
    board.write_text("".join(f"## Slice {n}: x\n- status: TODO\n- commit:\n\n" for n in (1, 2, 10)))
    for line in re.findall(r"^sed -i .*$", skill("build"), re.M):
        script = line.replace("<sha>", "abc1234")
        subprocess.run(["bash", "-c", script], env={"BOARD": str(board), "N": "1", "PATH": "/usr/bin:/bin"}, check=True)
    first, rest = board.read_text().split("## Slice 2:")
    assert "- status: DONE\n- commit: abc1234" in first
    assert "DONE" not in rest and "abc1234" not in rest


@pytest.mark.parametrize("rel", [f"skills/{n}/SKILL.md" for n in CHAIN] + ["agents/slice-builder.md", "agents/reviewer.md"])
def test_every_script_and_partial_named_exists(rel):
    text = read(rel)
    for name in set(re.findall(r"~/\.agents/bin/([a-z][\w-]*)", text)):
        assert (ROOT / "bin" / name).is_file(), name
    for name in set(re.findall(r"~/\.agents/partials/([\w-]+\.md)", text)):
        assert (ROOT / "agents/partials" / name).is_file(), name


@pytest.mark.parametrize("name", CHAIN)
def test_nothing_still_uses_the_retired_artifacts(name):
    for gone in ("plan.md", "STATE.md", "handoffs/", "project.yaml", "tickets.md"):
        assert gone not in skill(name), gone


# --- order that must hold ---------------------------------------------------------------


def test_review_walks_before_findings_and_posts_only_after_asking():
    review = skill("review")
    assert review.index("## Step 4: Walk") < review.index("## Step 5: Findings")
    real_post = re.search(r"mr-post-threads (?!.*--dry-run).*$", review, re.M)
    assert review.rindex("`question`") < real_post.start()


def test_ship_asks_before_pushing():
    step = skill("ship").split("## Step 4", 1)[1]
    assert step.index("`question`") < step.index("git push")


def test_reviewer_models_keep_company_code_off_personal_providers():
    routing = read("agents/partials/model-routing.md")
    rows = [l.split("|") for l in routing.splitlines() if re.match(r"\| (Slice|Branch) ", l)]
    assert len(rows) == 2
    for row in rows:
        assert "claude-agent/" in row[3] and "opencode-go/" in row[4]
    assert "Company code never goes to an `opencode-go` model" in routing
    for agent in ("reviewer", "slice-builder"):
        model = re.search(r"^model: (.*)$", read(f"agents/{agent}.md"), re.M).group(1)
        assert model.startswith("claude-agent/"), agent


# --- retired Org tools have no callers ----------------------------------------------------

SKIP_DIRS = {".git", ".agents", "stow", "__pycache__", ".pytest_cache", "node_modules"}


def retired_tool_references(root: Path) -> list[str]:
    hits = []
    for path in sorted(root.rglob("*")):
        if any(part in SKIP_DIRS for part in path.relative_to(root).parts):
            continue
        if path.is_symlink() or not path.is_file():
            continue
        try:
            text = path.read_text()
        except (OSError, UnicodeDecodeError):
            continue
        if any(tool in text for tool in RETIRED_TOOLS):
            hits.append(str(path.relative_to(root)))
    return hits


def test_retired_org_tools_are_removed():
    for tool in RETIRED_TOOLS:
        assert not (ROOT / "bin" / tool).exists(), tool
    assert not (ROOT / "tests" / "fixtures" / RETIRED_TOOLS[0]).exists()
    assert "check-pandoc" not in read("Makefile")


def test_no_skill_agent_script_or_test_references_retired_org_tools():
    assert retired_tool_references(ROOT) == []


@pytest.mark.parametrize("tool", RETIRED_TOOLS)
@pytest.mark.parametrize(
    "rel",
    [
        "skills/demo/SKILL.md",
        "agents/demo.md",
        "scripts/demo.sh",
        "tests/test_demo.py",
    ],
)
def test_retired_org_tool_guard_flags_a_planted_reference(tmp_path, rel, tool):
    planted = tmp_path / rel
    planted.parent.mkdir(parents=True)
    planted.write_text(f"Use {tool} for artifacts.\n")
    assert retired_tool_references(tmp_path) == [rel]


@pytest.mark.parametrize("rel", ["global/AGENTS.md.example", "config/opencode/opencode.json"])
def test_no_org_state_or_review_references_remain(rel):
    text = read(rel)
    assert "STATE.org" not in text
    assert "review.org" not in text
