"""Content contracts for the factory skills and agents (workflow-holistic-review).

Skills are prompts, so their guarantees are checked as text: a retired claim must not
come back, and a required step or field must stay present.
"""

from pathlib import Path

import pytest

ROOT = Path(__file__).parent.parent

RETIRED_TOOLS = ("md2" + "org", "org" + "-check")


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
    marker = "```markdown\n# Board: <title>"
    assert marker in arch, "board.md template missing from skills/arch/SKILL.md"
    return "# Board: <title>" + arch.split(marker, 1)[1].split("\n```", 1)[0] + "\n"


def test_arch_board_template_carries_acs_and_defaults_to_afk():
    template = board_template(read("skills/arch/SKILL.md"))
    assert template.count("- acs: AC") == 2
    assert "- mode: hitl" not in template
    assert "- mode: afk" in template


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


def test_builder_runs_affected_checks_per_slice_and_full_suite_only_when_fast():
    builder = read("agents/slice-builder.md")
    refactor = section(builder, "## Step 5: Refactor")
    assert "make check" not in refactor and "pytest 2>&1" not in refactor
    checks = section(builder, "## Step 2: Affected tests") + section(
        builder, "## Step 6: Checks"
    )
    for needle in ("--findRelatedTests", "testmon", "mirrored", "SUITE_SECONDS", "180"):
        assert needle in checks, needle
    assert "suite_seconds" in section(
        read("skills/build/SKILL.md"), "## Step 4:"
    )  # orchestrator records it


def test_build_stamps_the_tree_once_and_bisects_late_failures():
    final = section(read("skills/build/SKILL.md"), "## Step 10:")
    assert "checks-stamp write" in final
    assert "git bisect" in final and "--fixup" in final


def test_review_reuses_a_matching_stamp_and_records_checks():
    review = read("skills/review/SKILL.md")
    assert "checks-stamp check" in review
    assert 'fm set "$ARTIFACT_DIR/review.md" checks "$CHECKS"' in review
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
    "branch-personal": "opencode-go/glm-5.3-flash#high",
    "fallback-company": "claude-agent/opus#high",
    "fallback-personal": "opencode-go/kimi-k3.1-pro",
}


def test_build_and_review_route_reviewers_by_pass_and_plane():
    routing = read("agents/partials/model-routing.md")
    for model in ROUTING.values():
        assert model in routing, model
    assert "Company code never goes to an `opencode-go` model" in routing
    assert "frontmatter carries `ticket:`" in routing
    assert "#+TICKET" not in routing
    for rel in ("skills/build/SKILL.md", "skills/review/SKILL.md"):
        assert "model-routing.md" in section(read(rel), "## Subagent Routing"), rel
        for name, model in ROUTING.items():
            if (
                name != "fallback-company"
            ):  # build names opus#high as the implementing model
                assert model not in read(rel), (rel, model)


def test_reviewer_default_model_is_company_safe():
    front = read("agents/reviewer.md").split("\n---\n", 1)[0]
    model = [l for l in front.splitlines() if l.startswith("model:")][0]
    assert "opencode-go/" not in model


def test_reviewer_reads_targeted_context_and_criteria():
    reviewer = read("agents/reviewer.md")
    assert "head -40" not in reviewer
    assert "read the full file" not in reviewer
    for needle in (
        "enclosing function",
        "direct callers",
        "related tests",
        "- acs:",
        "tests last",
        "board.md",
        "plan.md",
    ):
        assert needle in reviewer, needle


def test_review_rules_require_evidence_and_gate_nitpicks_on_linters():
    rules = read("agents/partials/review-rules.md")
    assert "evidence:" in rules and "fix:" in rules and "verify:" in rules
    assert "[Question]" in rules.split("evidence", 1)[1]
    assert "ruff" in rules and "rubocop" in rules


# --- AC8 (D6, D8): branch passes, filter, auto-pass triple, report layout -----------


def test_review_rules_output_is_human_findings_then_machine_block():
    out = read("agents/partials/review-rules.md").split("## Output Format", 1)[
        1
    ]  # last section
    for needle in ("## Findings", "## Not covered", "## Machine", "evidence:"):
        assert needle in out, needle
    assert out.index("## Findings") < out.index("## Machine")
    assert "<relevant snippet>" not in out and "🧑" not in out


def test_review_fans_out_branch_passes_and_filters():
    review = read("skills/review/SKILL.md")
    for needle in (
        "in parallel",
        "correctness and criteria",
        "specialist frames",
        "architecture and simplification",
        "## Step 3b: Merge and Filter",
        "Orchestrator Filter",
    ):
        assert needle in review, needle
    rules = read("agents/partials/review-rules.md")
    assert "## Orchestrator Filter" in rules and "re-read" in rules


def test_auto_pass_requires_checks_findings_and_class():
    logic = section(
        read("agents/partials/risk-classifier.md"), "## Classification Logic"
    )
    assert (
        "CHECKS=pass" in logic
        and "after the filter" in logic
        and "escalation class" in logic
    )


def test_ship_carries_risk_into_company_mrs():
    template = read("skills/ship/templates/mr-description.md")
    assert "## Review risk" in template and "Not covered" in template
    assert "review.md" in template and "risk: escalate" in template
    ship = read("skills/ship/SKILL.md")
    assert "risk_reason" in ship and "review.md" in ship


# --- AC9 (D8): colleague MR comments --------------------------------------------------


def test_reviewer_pr_mode_drafts_mr_comments_in_the_poster_format():
    pr = (
        read("agents/reviewer.md")
        .split("## PR Review Mode", 1)[1]
        .split("## Self-Review Mode", 1)[0]
    )
    assert "## MR comments" in pr
    for needle in ("<path>:<line> new", "old", "## general", "Not covered"):
        assert needle in pr, needle


def test_review_posts_colleague_threads_only_on_explicit_go():
    flow = (
        read("skills/review/SKILL.md")
        .split("## Colleague MR", 1)[1]
        .split("\n## Step 1", 1)[0]
    )
    assert (
        "mr-comments.md" in flow and "mr-post-threads" in flow and "--dry-run" in flow
    )
    assert "question" in flow and "model-routing.md" in flow
    posting = [
        i
        for i, l in enumerate(flow.splitlines())
        if "bin/mr-post-threads" in l and "--dry-run" not in l
    ]
    asked = [i for i, l in enumerate(flow.splitlines()) if "`question`" in l]
    assert (
        posting and asked and asked[0] < posting[0]
    )  # the real post only after the explicit go


# --- AC10, AC11 (D9, D12, D2): orchestrator, slice-builder, quick lane ----------------

REPORT = "DONE <sha> | checks pass | ACs: AC1→test_x"


def frontmatter(rel: str) -> dict:
    import yaml

    return yaml.safe_load(read(rel).split("---\n", 2)[1])


def test_slice_builder_agent_runs_the_tdd_loop_and_reports_the_fixed_line():
    fm = frontmatter("agents/slice-builder.md")
    assert fm["mode"] == "subagent" and "opencode-go/" not in fm["model"]
    perms = {(p["action"], p["resource"]): p["effect"] for p in fm["permissions"]}
    assert perms[("edit", "*")] == "allow" and perms[("subagent", "*")] == "deny"
    body = read("agents/slice-builder.md")
    steps = [
        "Explore",
        "Affected tests and criteria",
        "RED",
        "GREEN",
        "Refactor",
        "Checks",
        "Report",
    ]
    positions = [
        body.index(f"## Step {i}: {name}") for i, name in enumerate(steps, start=1)
    ]
    assert positions == sorted(positions)
    for needle in (
        REPORT,
        "READY | checks pass",
        "BLOCKED",
        "slice-report",
        "Deviation Rules",
        "Authentication Gate",
        "--fixup",
        "ACs:",
        "board.md",
        "plan.md",
    ):
        assert needle in body, needle


def test_build_is_an_orchestrator_that_never_edits_code():
    build = read("skills/build/SKILL.md")
    assert "never edits code" in build
    for gone in (
        "## Step 6: RED",
        "## Step 7: GREEN",
        "## Deviation Rules",
        "## Authentication Gate Protocol",
    ):
        assert gone not in build, gone
    for needle in (
        "slice-builder",
        "sessionID",
        "slice-report",
        REPORT,
        "checks-stamp write",
        "only writer of `board.md`",
        "STATE.md",
    ):
        assert needle in build, needle


def test_build_pauses_hitl_slices_before_commit():
    build = read("skills/build/SKILL.md")
    hitl = [l for l in build.splitlines() if "mode: hitl" in l or "`hitl`" in l]
    assert any("question" in l for l in hitl), (
        "hitl pause goes through the question tool"
    )


def test_build_filters_findings_by_running_verify_on_unchanged_code():
    build = read("skills/build/SKILL.md")
    rules = read("agents/partials/review-rules.md")
    assert "Orchestrator Filter" in build
    assert "verify:" in rules and "unchanged code" in rules


def test_quick_lane_writes_review_md_for_ship():
    adhoc = (
        read("skills/build/SKILL.md")
        .split("## Ad-hoc Mode", 1)[1]
        .split("\n## Step", 1)[0]
    )
    for needle in ("review.md", "reviewed_head", "status", "checks", "risk"):
        assert needle in adhoc, needle


def test_workflow_chain_files_never_write_or_check_org():
    for rel in (
        "skills/spec/SKILL.md",
        "skills/arch/SKILL.md",
        "skills/build/SKILL.md",
        "skills/review/SKILL.md",
        "skills/ship/SKILL.md",
        "skills/handoff/SKILL.md",
        "agents/slice-builder.md",
        "agents/reviewer.md",
    ):
        text = read(rel)
        for gone in (".org",):
            assert gone not in text, (rel, gone)


# --- AC5 (D5): retired Org tools have no callers ------------------------------------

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


def test_workflow_chain_switches_paths_and_fields_to_markdown_frontmatter():
    spec = read("skills/spec/SKILL.md")
    assert "decisions.md" in spec and "fm set" in spec
    assert "ticket" in spec and "parent" in spec
    arch = read("skills/arch/SKILL.md")
    assert "plan.md" in arch and "board.md" in arch and "fm set" in arch
    assert "ticket" in arch and "parent" in arch
    assert 'fm set "$DIR/board.md" created' in arch
    assert 'fm set "$DIR/board.md" ticket' in arch
    assert 'fm set "$DIR/board.md" parent' in arch
    build = read("skills/build/SKILL.md")
    for needle in (
        "board.md",
        "plan.md",
        "STATE.md",
        "review.md",
        "fm set",
        "suite_seconds",
        "sed",
        "- status:",
        "- commit:",
        "board-check",
    ):
        assert needle in build, needle
    review = read("skills/review/SKILL.md")
    assert "review.md" in review and "board.md" in review and "plan.md" in review
    for key in ("reviewed_head", "status", "checks", "risk", "risk_reason", "fm set"):
        assert key in review, key
    ship = read("skills/ship/SKILL.md")
    assert "review.md" in ship and "board.md" in ship
    for key in ("reviewed_head", "status", "risk", "risk_reason", "fm get"):
        assert key in ship, key
    handoff = read("skills/handoff/SKILL.md")
    assert "STATE.md" in handoff and "handoffs/" in handoff and "fm set" in handoff
    assert "position" in handoff and "branch" in handoff


def test_build_updates_board_md_with_line_edits_and_validates():
    build = read("skills/build/SKILL.md")
    assert 'BOARD="$DIR/board.md"' in build
    assert 'sed -i "/^## Slice $N:/,/^## / s/^- status:' in build
    assert "s/^- commit:" in build
    assert '~/.agents/bin/board-check "$BOARD"' in build


def test_docs_document_the_markdown_artifact_chain_and_plane_rule():
    agents = read("AGENTS.md")
    for name in ("decisions.md", "plan.md", "board.md", "review.md", "STATE.md"):
        assert name in agents, name
    for old in ("decisions.org", "plan.org", "board.org", "review.org", "STATE.org"):
        assert old not in agents, old
    for key in (
        "ticket",
        "parent",
        "proposal",
        "state",
        "branch",
        "position",
        "status",
        "reviewed_head",
    ):
        assert key in agents, key
    assert "agent-facing" in agents and "calling project's root" in agents
    readme = read("README.md")
    assert "STATE.md" in readme and "STATE.org" not in readme
    assert "Markdown" in readme


def test_docs_describe_the_split():
    for rel in ("AGENTS.md", "README.md"):
        text = read(rel)
        assert "slice-builder" in text, rel
    agents = read("AGENTS.md").lower()
    assert "opencode run" in agents and "child session" in agents


# --- AC12 (D4, D10): company mode — epic tickets and the Jira queue -------------------

QUEUE_JQL = (
    'parent = EPIC AND statusCategory != Done AND status in ("Dev Pick Up", "To Do")'
)


def test_arch_epic_mode_drafts_tickets_and_creates_them_only_after_approval():
    epic = (
        read("skills/arch/SKILL.md")
        .split("## Epic Mode", 1)[1]
        .split("\n## Step", 1)[0]
    )
    assert "tickets.md" in epic and "AC1:" in epic and "blocks" in epic.lower()
    assert "`question`" in epic
    assert epic.index("`question`") < epic.index("acli jira workitem create")


def test_arch_company_ticket_planning_is_mechanical():
    arch = read("skills/arch/SKILL.md")
    company = arch.split("### 1b. Jira key", 1)[1].split("### 1c.", 1)[0]
    for needle in ("no approval", "stop and ask", "no `plan.md`", "Jira comment"):
        assert needle in company, needle


def test_build_runs_the_jira_queue_with_one_authorisation():
    queue = (
        read("skills/build/SKILL.md")
        .split("## Queue Mode", 1)[1]
        .split("\n## Step", 1)[0]
    )
    assert QUEUE_JQL in queue
    for needle in (
        '"In Dev"',
        '"Code Review"',
        "blocks",
        "`question`",
        "once per queue run",
        "one folder, branch and MR per ticket",
    ):
        assert needle in queue, needle


def test_ship_links_the_ticket_in_company_mrs():
    assert "Ticket:" in read("skills/ship/templates/mr-description.md")


# --- AC3 (D5): board.md template passes board-check ----------------------------------


def board_md_template(arch: str) -> str:
    marker = "```markdown\n# Board: <title>"
    assert marker in arch, "board.md template missing from skills/arch/SKILL.md"
    body = arch.split(marker, 1)[1].split("\n```", 1)[0]
    return "# Board: <title>" + body + "\n"


def test_arch_board_md_template_passes_board_check(tmp_path):
    import subprocess

    template = board_md_template(read("skills/arch/SKILL.md"))
    assert "## Slice 1:" in template and "## Slice 2:" in template
    for key in ("status", "mode", "blocks", "blocked_by", "acs", "commit"):
        assert f"- {key}:" in template, key
    board = tmp_path / "board.md"
    board.write_text(template)
    result = subprocess.run(
        [str(ROOT / "bin" / "board-check"), str(board)],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize("rel", ["global/AGENTS.md.example", "config/opencode/opencode.json"])
def test_no_org_state_or_review_references_remain(rel):
    text = read(rel)
    assert "STATE.org" not in text
    assert "review.org" not in text
