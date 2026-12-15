"""Content contracts for the factory skills and agents (workflow-holistic-review).

Skills are prompts, so their guarantees are checked as text: a retired claim must not
come back, and a required step or field must stay present.
"""

from pathlib import Path

ROOT = Path(__file__).parent.parent


def read(rel: str) -> str:
    return (ROOT / rel).read_text()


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


# --- AC2, AC3 (D4, D10, D2): acceptance-criteria schemas -----------------------------


def board_template(arch: str) -> str:
    return arch.split("```org\n#+TITLE: Board:", 1)[1].split("```", 1)[0]


def test_arch_board_template_carries_acs_and_defaults_to_afk():
    template = board_template(read("skills/arch/SKILL.md"))
    assert template.count(":ACS: AC") == 2
    assert ":MODE: hitl" not in template
    assert ":MODE: afk" in template


def test_arch_plan_templates_number_their_criteria():
    arch = read("skills/arch/SKILL.md")
    assert "- [ ] AC1:" in arch and "- [ ] AC2:" in arch  # Feature plan
    for section in ("### ML Experiment Plan", "### API QoL Plan", "### CI/CD Plan"):
        body = arch.split(section, 1)[1].split("\n---\n", 1)[0]
        assert "AC1" in body, section


def test_arch_shows_traceability_table_and_escalates_open_decisions():
    arch = read("skills/arch/SKILL.md")
    assert "| AC | Slice | Test |" in arch
    assert "@spec" in arch.split("## Gotchas", 1)[1].split("## Step 1", 1)[0]


def test_review_writes_check_and_risk_keywords():
    review = read("skills/review/SKILL.md")
    for kw in ("RISK=", "RISK_REASON="):
        assert kw in review, kw
