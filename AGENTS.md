# Agents Guide: dotagents

Skills run in the main conversation and write artifacts, invoked with
`@<skill-id>`; agents are isolated subagents that return findings only.

```
skills/<name>/SKILL.md   ← one skill per file
agents/<name>.md         ← one agent per file
```

`make link` stows skills, agents, plugins, harness config (`config/`) and the shared `bin/` and `partials/` into
OpenCode and `~/.agents/` as symlinks (edits apply in place).
Personal global rules live at `global/AGENTS.md` (gitignored; template
`global/AGENTS.md.example`). See the [README](README.md) for the targets and the
`make link` / `make lint` commands.

## Skills vs Agents

|                      | Skills                   | Agents                                               |
|----------------------|--------------------------|------------------------------------------------------|
| **Invocation**       | `@<skill-id>`            | `@agent-name` or auto-matched by description         |
| **Writes artifacts** | Yes                      | No — findings only                                   |
| **Best for**         | Workflows, orchestration | File-heavy reading that shouldn't bloat main context |

## Artifact Chain

Skills hand context to each other through `.agents/artifacts/<slug>/`:

| Artifact                    | Written by                        | Read by                        |
|-----------------------------|-----------------------------------|--------------------------------|
| `<slug>/decisions.md`       | `@spec`                           | `@arch`                        |
| `<slug>/plan.md`            | `@arch`                           | `@review`, `@ship`             |
| `<slug>/board.md`           | `@arch`                           | `@build`, `@review`, `@ship`   |
| `<slug>/review.md`          | `@review`, `@build` (Quick lane)  | `@ship`                        |

`<slug>` is the work folder name, resolved by `artifact-dir` (explicit slug, ticket
key via the frontmatter `ticket:`, or the only active folder). Artifacts are
Markdown with flat YAML frontmatter (`key: scalar`, read and written by `bin/fm`):
`ticket` and `parent` identify the work, `proposal` (`unproposed`, `proposed`,
`ticketed`, `dropped`) and `state` (`parked`, `dropped`) are the non-derived fields
skills write, `review.md` adds `reviewed_head`, `status`, `checks`, `risk` and
`risk_reason`, and `.agents/STATE.md` carries `branch` and `position`. Schemas live
with their owners: the board shape and its fixed line-oriented slice list
(`bin/board-check`) in `skills/arch/SKILL.md`, the decision log in
`skills/spec/SKILL.md`, the review report in `~/.agents/partials/review-rules.md`,
risk classification in `~/.agents/partials/risk-classifier.md`.

## Workflow

```
@spec → @arch → @build → @review → @ship
```

This is the **software factory model**: humans own specs/plans (upstream), agents
own implementation/review (downstream). `@build` runs slices unattended and pauses
only on `- mode: hitl` slices. `@review` is the HITL point, where risk classification
determines whether human review is needed. Conversation output is terse (1-3 lines
of routing); detail lives in artifacts. Small changes take the Quick lane: ad-hoc
`@build` writes `review.md` itself, so `@ship` follows directly.

`@build` is an orchestrator that never edits code. Per slice it spawns a
`slice-builder` child (explore → affected tests and criteria → RED → GREEN →
refactor → checks → report), a `reviewer` child, filters the findings, relays them
to the same builder by `sessionID`, and records the commit the builder reports as
`DONE <sha> | checks pass | ACs: AC1→test_x` (checked by `bin/slice-report`). The
full suite runs once at the end and is stamped by tree hash (`bin/checks-stamp`), so
`@review` and `@ship` reuse it. See `skills/build/SKILL.md`.

Where work runs:

- **Same session** — interactive judgment: `@spec`, `@arch`, the findings filter,
  approvals (through the `question` tool), MR comment editing.
- **Child session** (`subagent`, model pinned per call, resumable by `sessionID`,
  nesting depth 1) — slice builders, reviewer passes (2-3 in parallel on the
  branch), `explore`.
- **`opencode run`** — only work with no parent session or that needs config
  isolation: handoffs, the standup automation, eval arms.

## Certified Projects

For compliance requirements (e.g. HITRUST E1), projects can opt into per-slice
merge requests. Create `.agents/project.yaml` with `certified: true`:

```yaml
certified: true
```

When certified:
- `@build` creates a separate branch for each slice (`${BRANCH}-s${N}`)
- `@ship` creates one MR per slice in dependency order, targeting the parent branch
- Each slice can be reviewed and merged independently

When not certified (default):
- `@build` commits all slices to a single branch
- `@ship` creates one MR at the end

The detection uses a shared snippet (`<!-- project-config-detection:begin -->`)
embedded in `@build` and `@ship` (three copies total — two in `@ship`, one in
`@build`; kept byte-identical and enforced by
`test_all_three_snippets_are_byte_identical` in
`tests/test_project_config_detection.py`). Only literal `true`/`True`/`TRUE`
values are recognized; quoted strings and YAML 1.1 variants (`yes`, `on`) are not.

## Project State

`.agents/STATE.md` carries cross-session context (branch, position, decisions,
blockers). Work-scoped handoffs live in `<slug>/handoffs/`; standalone handoffs
(when no work folder is active) go to `.agents/handoffs/`. `.agents/` is
disposable and self-ignoring; only `.agents/conventions.md` is tracked. In a linked
git worktree, `artifact-dir` symlinks the main checkout's untracked `.agents/`
entries into the worktree, so every worktree shares one set of artifacts and one
`STATE.md`.

## Work Index Plane Rule

The work index is one live page for both planes, fed by the roots config tagged
`personal` and `company` (D6). The `work` CLI (including `work scan --json`) and the
page are human-only: no skill or agent calls them, because they read both planes. Any future agent-facing reader of the index returns
only items under the calling project's root, so company work never leaks into a
personal session. No agent-facing access is implemented in the current plan; this
rule binds every script or tool that ever adds it.

## Review Rules Override

The `reviewer` loads `~/.agents/partials/review-rules.md` and overlays
`.agents/review.md` when present. Template: `templates/review.md.example`.

## Assessment

`@assess` surveys a multi-repo system. It fans out at most 4 `assess-surveyor`
subagents at a time and writes its run folder `.agents/artifacts/assess-<system>-<YYYY-MM>/`
(`preflight.md`, `surveys/<repo>.md`, later `findings.md`, `verification.md`,
`cross-repo.md`, `log-check.md`, `changes.md`) as Markdown with flat frontmatter.
The repo manifest `.agents/system.md` persists across runs. The surveyor writes under
`.agents/**` with shell heredocs; the helper scripts live beside the skill
(`skills/assess/*.py`). Triage states are the finding `triage` field
`NEW | ACCEPTED | REJECTED | EDITED | AGREED` (a rejected finding carries `reason`); a
repeat run compares with the latest earlier run (`compare_runs.py`) and `@assess
agreed` marks the IDs the team named, then writes draft tickets and `@spec` seeds
(never Jira).

`@reporting` turns a work folder into one Markdown report (assessment, status, decision
or architecture; `report.md` and `published.md` with frontmatter) and owns every
Confluence write: preview, `phi_scan.py` (exit 1 blocks), explicit confirmation, then a
child page under "Tech Assessments". Space and parent are remembered in
`.agents/confluence.md`. It never writes to Jira.

Every skill and agent is listed in the [README](README.md).
