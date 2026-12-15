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
