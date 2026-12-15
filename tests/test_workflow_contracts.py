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


# --- AC4, AC5 (D7): checks run once, stamped by tree hash ---------------------------


def section(text: str, heading: str) -> str:
    return text.split(heading, 1)[1].split("\n## ", 1)[0]


def test_build_runs_affected_checks_per_slice_and_full_suite_only_when_fast():
    build = read("skills/build/SKILL.md")
    refactor = section(build, "## Step 8:")
    assert "make check" not in refactor and "pytest 2>&1" not in refactor
    checks = section(build, "## Step 9:")
    for needle in ("--findRelatedTests", "testmon", "mirrored", "#+SUITE_SECONDS:", "180"):
        assert needle in checks, needle


def test_build_stamps_the_tree_once_and_bisects_late_failures():
    final = section(read("skills/build/SKILL.md"), "## Step 14:")
    assert "checks-stamp write" in final
    assert "git bisect" in final and "--fixup" in final


def test_review_reuses_a_matching_stamp_and_records_checks():
    review = read("skills/review/SKILL.md")
    assert "checks-stamp check" in review
    assert 'CHECKS="$CHECKS"' in review
    ticks = [l for l in review.splitlines() if "Checks: ✅" in l]
    assert len(ticks) == 1 and "CHECKS=pass" in ticks[0]  # the rule, never a bare claim


def test_ship_skips_checks_on_a_matching_stamp():
    ship = section(read("skills/ship/SKILL.md"), "## Step 1:")
    assert "checks-stamp check" in ship and "MATCH" in ship


# --- AC6, AC7 (D5, D6): reviewer routing, context and evidence ----------------------

ROUTING = {
    "slice-company": "claude-agent/sonnet#medium",
    "slice-personal": "opencode-go/glm-5.3-flash",
    "branch-company": "claude-agent/sonnet#high",
    "branch-personal": "opencode-go/glm-5.4#high",
    "fallback-company": "claude-agent/opus#high",
    "fallback-personal": "opencode-go/kimi-k3.1-pro",
}


def test_build_and_review_route_reviewers_by_pass_and_plane():
    for rel in ("skills/build/SKILL.md", "skills/review/SKILL.md"):
        routing = section(read(rel), "## Subagent Routing")
        for model in ROUTING.values():
            assert model in routing, (rel, model)
        assert "company" in routing.lower() and "#+TICKET:" in routing


def test_reviewer_default_model_is_company_safe():
    front = read("agents/reviewer.md").split("\n---\n", 1)[0]
    model = [l for l in front.splitlines() if l.startswith("model:")][0]
    assert "opencode-go/" not in model


def test_reviewer_reads_targeted_context_and_criteria():
    reviewer = read("agents/reviewer.md")
    assert "head -40" not in reviewer
    assert "read the full file" not in reviewer
    for needle in ("enclosing function", "direct callers", "related tests", ":ACS:", "tests last"):
        assert needle in reviewer, needle


def test_review_rules_require_evidence_and_gate_nitpicks_on_linters():
    rules = read("agents/partials/review-rules.md")
    assert "evidence:" in rules and "fix:" in rules and "verify:" in rules
    assert "[Question]" in rules.split("evidence", 1)[1]
    assert "ruff" in rules and "rubocop" in rules


# --- AC8 (D6, D8): branch passes, filter, auto-pass triple, report layout -----------


def test_review_rules_output_is_human_findings_then_machine_block():
    out = read("agents/partials/review-rules.md").split("## Output Format", 1)[1]  # last section
    for needle in ("## Findings", "## Not covered", "## Machine", "evidence:"):
        assert needle in out, needle
    assert out.index("## Findings") < out.index("## Machine")
    assert "<relevant snippet>" not in out and "🧑" not in out


def test_review_fans_out_branch_passes_and_filters():
    review = read("skills/review/SKILL.md")
    for needle in ("in parallel", "correctness and criteria", "specialist frames", "architecture and simplification",
                   "## Step 3b: Merge and Filter", "re-read"):
        assert needle in review, needle


def test_auto_pass_requires_checks_findings_and_class():
    logic = section(read("agents/partials/risk-classifier.md"), "## Classification Logic")
    assert "CHECKS=pass" in logic and "after the filter" in logic and "escalation class" in logic


def test_ship_carries_risk_into_company_mrs():
    template = read("skills/ship/templates/mr-description.md")
    assert "## Review risk" in template and "Not covered" in template
    assert "#+RISK_REASON:" in read("skills/ship/SKILL.md")


# --- AC9 (D8): colleague MR comments --------------------------------------------------


def test_reviewer_pr_mode_drafts_mr_comments_in_the_poster_format():
    pr = read("agents/reviewer.md").split("## PR Review Mode", 1)[1].split("## Self-Review Mode", 1)[0]
    assert "## MR comments" in pr
    for needle in ("<path>:<line> new", "old", "## general", "Not covered"):
        assert needle in pr, needle


def test_review_posts_colleague_threads_only_on_explicit_go():
    flow = read("skills/review/SKILL.md").split("## Colleague MR", 1)[1].split("\n## Step 1", 1)[0]
    assert "mr-comments.md" in flow and "mr-post-threads" in flow and "--dry-run" in flow
    assert "question" in flow and "claude-agent/sonnet#high" in flow
    posting = [i for i, l in enumerate(flow.splitlines()) if "bin/mr-post-threads" in l and "--dry-run" not in l]
    asked = [i for i, l in enumerate(flow.splitlines()) if "`question`" in l]
    assert posting and asked and asked[0] < posting[0]  # the real post only after the explicit go
