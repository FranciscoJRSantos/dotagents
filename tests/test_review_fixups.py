"""Contract checks for the review fixups (workflow-holistic-review)."""

from pathlib import Path

ROOT = Path(__file__).parent.parent


def read(rel: str) -> str:
    return (ROOT / rel).read_text()


def section(text: str, heading: str) -> str:
    return text.split(heading, 1)[1].split("\n## ", 1)[0]


def test_build_step_10_caps_the_fixup_retry_and_stops_on_preexisting_failures():
    final = section(read("skills/build/SKILL.md"), "## Step 10:")
    assert "predates this work" in final and "one fixup round" in final


def test_build_step_5_keeps_resumed_slice_files_in_review_scope():
    review_step = section(read("skills/build/SKILL.md"), "## Step 5:")
    assert "not** resumed" in review_step or "not resumed" in review_step


def test_build_validates_the_done_sha_before_recording_it():
    assert 'git rev-parse --verify --quiet "<sha>^{commit}"' in read("skills/build/SKILL.md")


def test_surviving_critical_pauses_an_afk_slice():
    step = section(read("skills/build/SKILL.md"), "## Step 7:")
    assert "surviving **Critical** pauses" in step and "`question`" in step


def test_ship_points_at_build_step_9_and_10():
    ship = read("skills/ship/SKILL.md")
    assert "@build` Step 13" not in ship and "@build` Step 14" not in ship
    assert "Step 9" in ship and "Step 10" in ship


def test_agents_artifact_chain_lists_new_readers_and_writers():
    agents = read("AGENTS.md")
    assert "`@build`, `@review`, `@ship`" in agents
    assert "`@build` (Quick lane)" in agents
