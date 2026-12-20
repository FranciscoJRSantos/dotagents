---
name: handoff
description: >
  Compact the current conversation into a handoff document so a fresh agent
  can continue the work. When a work folder is
  active, writes to <slug>/handoffs/<timestamp>.md; otherwise falls back to
  .agents/handoffs/<timestamp>.md, syncs .agents/STATE.md, and in OpenCode
  opens the next session on the handoff. Use when the user says "handoff", "write a handoff",
  "prepare a handoff for the next session", or is ending a session mid-work.
  Entry point: @handoff [what the next session will focus on]
argument-hint: "What will the next session be used for?"
disable-model-invocation: true
---

Write a handoff document summarising the current conversation so a fresh agent
can continue the work without re-reading this session.

---

## Gotchas

- When `ARTIFACT_DIR` is set (a work folder is active), write the handoff to
  `$ARTIFACT_DIR/handoffs/<timestamp>.md` BECAUSE handoffs belong to the work
  they describe, and archiving the folder moves them together.
- When no work folder is active, fall back to `.agents/handoffs/<timestamp>.md`
  BECAUSE handoffs still need a stable location, but they are not tied to any
  specific piece of work.
- Never write the handoff to the project root or the OS temp dir BECAUSE
  `.agents/` is the agent's own disposable workspace (gitignored), `$TMPDIR` is
  empty on some machines, and a root-level file breaks `make lint-*` and `git status`.
- Always update `.agents/STATE.md` (position, current_branch, decisions, blockers)
  BECAUSE that is what `@arch` reads to bootstrap the next session.
- Sync `.agents/STATE.md` without asking BECAUSE the user approved it every time (12 "Yes
  update the state" replies since September); the summary line still names the new
  position, so a wrong one is visible and easy to fix.
- From a coordinator session (a non-git root such as dotme or AIH), run every step
  with `workdir` set to the repo the work is in, or keep the coordinator when the
  work spans repos BECAUSE each bash block is a fresh shell, and from the
  coordinator `artifact-dir`, `git` and `STATE.md` silently resolve to the wrong place.
- Open the next session with `handoff-session` and never pass `--auto` to it BECAUSE
  its first turn must only read and summarise; the user starts the work with "go".
- Never duplicate content already in artifacts (.agents/artifacts/*), specs, plans,
  ADRs, commits, or diffs — reference them by relative path or URL instead BECAUSE
  duplicating causes the two copies to drift.
- Always redact API keys, passwords, tokens, and PII BECAUSE the handoff may be
  shared or left on disk.

---

## Step 0: Resolve the Work Folder

```bash
OUT=$(~/.agents/bin/artifact-dir ""); rc=$?
echo "$OUT"
if [ $rc -eq 0 ]; then
  ARTIFACT_DIR=$(echo "$OUT" | sed -n 's/^ARTIFACT_DIR=//p')
  echo "Work folder: $ARTIFACT_DIR"
else
  echo "No active work folder — using .agents/handoffs/"
  unset ARTIFACT_DIR
fi
```

If `ARTIFACT_DIR` is set, handoffs go to `$ARTIFACT_DIR/handoffs/`; otherwise to
`.agents/handoffs/`.

---

## Step 1: Gather Context

Read the current position:
- `.agents/STATE.md` (branch, stage, decisions, blockers) — create on the fly if absent
- The most recent files in `.agents/artifacts/` (plan.md, board.md, review.md)
- Current branch and `git status`

## Step 2: Determine Next Focus

If the user passed an argument, tailor the doc to that focus. Otherwise use the
`position` frontmatter field in `STATE.md` to infer the next step (e.g. `implementing` → next is
`review`).

## Step 3: Write the Handoff

Write to `$ARTIFACT_DIR/handoffs/<timestamp>.md` (when a work folder is active) or
`.agents/handoffs/<timestamp>.md` (fallback), containing:

- **Current state** — branch, stage, what is done and what is not
- **Context** — references to artifacts/plans/ADRs by path, never duplicated
- **Next actions** — concrete, ordered, matching the current workflow stage
- **Suggested skills** — which repo skills to invoke next (`@spec`, `@arch`,
  `@build`, `@review`, `@ship`), with the entry point
- **Redactions** — note anything deliberately omitted for secrecy

<!-- agents-gitignore:begin — shared verbatim across every skill that writes into .agents/; make lint-agents checks identity -->
```bash
# .agents/ is agent state: ignore everything except the shared, tracked files.
mkdir -p .agents
[ -f .agents/.gitignore ] || printf '*\n!.gitignore\n!conventions.md\n!review.md\n' > .agents/.gitignore
```
<!-- agents-gitignore:end -->

### 3a. Write as Markdown first

```bash
if [ -n "${ARTIFACT_DIR:-}" ]; then
  mkdir -p "$ARTIFACT_DIR/handoffs"
  ts=$(date +%Y%m%d-%H%M%S)
  HANDOFF_MD="$ARTIFACT_DIR/handoffs/$ts.md"
else
  mkdir -p .agents/handoffs
  ts=$(date +%Y%m%d-%H%M%S)
  HANDOFF_MD=".agents/handoffs/$ts.md"
fi

cat > "$HANDOFF_MD" <<'EOF'
# Handoff: <title>

**Branch:** <branch>
**Position:** <one-line position>
**Last updated:** <ISO 8601 timestamp>

---

## Current State

<what is done and what is not>

---

## Context

<references to artifacts/plans/ADRs by path, never duplicated>

---

## Next Actions

<concrete, ordered list matching the current workflow stage>

---

## Suggested Skills

- **@<skill>** — <what to do with it>

---

## Redactions

<Anything deliberately omitted for secrecy, or "None.">
EOF
```

### 3b. Set the frontmatter fields

```bash
BRANCH=$(git branch --show-current)
TICKET=$(echo "$BRANCH" | grep -oE '[A-Z]+-[0-9]+' | head -1 || true)

~/.agents/bin/fm set "$HANDOFF_MD" title "Handoff: <title>"
~/.agents/bin/fm set "$HANDOFF_MD" branch "$BRANCH"
~/.agents/bin/fm set "$HANDOFF_MD" ticket "$TICKET"
~/.agents/bin/fm set "$HANDOFF_MD" position "<position>"
~/.agents/bin/fm set "$HANDOFF_MD" repo "$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
echo "$HANDOFF_MD"
```

## Step 4: Sync STATE.md

Update `.agents/STATE.md` (creating it if absent)
with the new position, branch, and any decisions/blockers surfaced during the
session. The block keeps existing frontmatter fields and body and creates the
file with empty `## Decisions` and `## Blockers` sections when it is missing:

```bash
# Through the link a worktree shares: STATE.md is repo-wide, so with two active
# worktrees the last writer sets the position.
STATE=$(readlink -f .agents/STATE.md)
[ -n "$STATE" ] && [ -d "$(dirname "$STATE")" ] || { echo "STATE.md not resolvable: run artifact-dir from the project root" >&2; exit 1; }
POSITION=<position — include handoff file path and next session focus>
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
[ -f "$STATE" ] || printf '# State\n\n## Decisions\n\n## Blockers\n' > "$STATE"
CREATED=$(~/.agents/bin/fm get "$STATE" created 2>/dev/null || true)
~/.agents/bin/fm set "$STATE" title "State"
~/.agents/bin/fm set "$STATE" created "${CREATED:-$NOW}"
~/.agents/bin/fm set "$STATE" updated "$NOW"
~/.agents/bin/fm set "$STATE" branch "$(git branch --show-current)"
~/.agents/bin/fm set "$STATE" position "$POSITION"
```

Add any new decisions under `## Decisions` and blockers under `## Blockers`, one
`- <YYYY-MM-DD> — <text>` item each, in Markdown (`path`, `` `code` ``). Read the
fields back with `~/.agents/bin/fm get "$STATE" position` and
`~/.agents/bin/fm keys "$STATE"` to confirm them.

Keep it lean — decisions, blockers, and position only. Set `position` to point
at the handoff file, e.g. `handoff written — <slug>/handoffs/<ts>.md; next session: <focus>`.

## Step 5: Open the Next Session

```bash
~/.agents/bin/handoff-session "$HANDOFF_MD" "<next session focus>"
```

Inside OpenCode it starts the next session in the background, with this session's
agent and model, in the coordinator project above the repo (or the repo when it has
no coordinator), tells it which repo to work in, and prints `NEXT_SESSION: <title>`. Outside OpenCode, or when the
current session can't be identified, it prints `MANUAL: <prompt to paste>`.

Reply with the handoff path, a 3-line summary, the new `position`, and either
"Next session `<title>` is open: switch to it and say go" or the manual prompt.

---

## Quality Bar

A good handoff should:
- Let a fresh agent continue with zero questions to the user
- Reference artifacts rather than duplicating them
- Be free of secrets
- Leave STATE.md consistent so the next session reads the correct position
- Use Markdown inline code (`path`) in STATE.md
