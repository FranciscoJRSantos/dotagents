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

Skills hand context to each other through one folder per piece of work,
`.agents/artifacts/<slug>/` in the project's top folder, or in the repo when
it stands alone:

| Artifact              | Written by  | Read by                                  |
|-----------------------|-------------|------------------------------------------|
| `<slug>/decisions.md` | `@spec`     | `@arch`, `@review`, `@ship`              |
| `<slug>/board.md`     | `@arch`, `@build` (Quick lane) | `@build`, `@review`, `@ship` |
| `<slug>/review.md`    | `@review`   | `@ship`                                  |

There is nothing else: no plan file, no handoff files, no repo-wide state file. The board
holds the approach, criteria, slices and notes, and names its repo. `bin/artifact-dir`
finds or creates the folder (slug, ticket key, or the only active folder) and prints
`ARTIFACT_DIR=` and `REPO=`; every skill runs its commands in `REPO`.

Artifacts are Markdown with flat YAML frontmatter (`key: scalar`, read and written by
`bin/fm`): `ticket`, and on the board `repo`, `mr`, `suite_seconds` and
`checks_passed_tree`; on the review `reviewed_head`, `status` and `checks`. Schemas live
with their owners: the board in `skills/arch/SKILL.md` (checked by `bin/board-check`), the
decision log in `skills/spec/SKILL.md`, the review report in
`agents/partials/review-rules.md`.

## Workflow

| Lane  | For                                  | Steps                                     |
|-------|--------------------------------------|-------------------------------------------|
| Ask   | questions, nothing merged            | a plain prompt                            |
| Quick | code, the default                    | `@build` → `@review` → `@ship`            |
| Full  | several repos, a data or API contract, a production model, patient data, an open decision | `@spec` → `@arch` → `@build` → `@review` → `@ship` |

The user picks the lane by naming the skill.

- `@build` never edits code. Per slice it spawns a `slice-builder` child and records the
  commit from its last line, `DONE <sha> | checks pass | ACs: AC1→test_x` (checked by
  `bin/slice-report`). The full suite runs once at the end and is stamped by tree hash
  (`bin/checks-stamp`), so `@review` and `@ship` reuse it.
- The branch gets **one** review. A slice gets its own only when the board marks it
  `- review: yes`.
- `@review` walks the user through the three to five places that matter before showing any
  finding, while the `reviewer` passes run in the background.
- `@ship` opens one MR per board, and archives the folder after the merge.
- `@handoff` opens the next session with everything in its prompt and archives this one.

Child sessions (`subagent`, model pinned per call, resumable by `sessionID`, one level
deep) do the building and the reviewing. Judgment stays in the main session. `opencode run`
is only for work with no parent session: handoffs, the standup automation, eval arms.

`.agents/` is disposable and ignores itself; only `conventions.md` and `review.md` are
tracked. In a linked git worktree, `artifact-dir` links the main checkout's untracked
`.agents/` entries in, so every worktree shares them.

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
