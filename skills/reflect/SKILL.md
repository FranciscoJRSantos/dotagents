---
name: reflect
description: >
  Weekly harness retrospective: audits every memory store and auto-dream log,
  proposes memory hygiene actions and evidence-backed diffs to the harness (skills,
  agents, global rules, OpenCode config) in one short Markdown note. Use when the user
  says "reflect", "review my memories", "harness retrospective", "improve my
  harness", "@reflect". Read-only on memory, config and harness; writes only the
  note. Entry point: @reflect [days]
---

# Reflect Skill

One read-only pass over the user's memory stores, the week's sessions in every
OpenCode project, auto-dream runs and recent harness commits. `collect.py` gathers the mechanical facts; the model turns them
into a short note with concrete memory-hygiene actions and at most five
evidence-backed harness proposals. Nothing is applied: the user reads the note
and decides.

---

## Gotchas

- Never edit memory files, plugin state or logs, skills, agents, global rules or
  `~/.config/opencode` BECAUSE this pass is read-only; a harness that edits itself
  without review slowly drifts and the user must approve every change.
- Never save the reflect note into memory BECAUSE the memory store is the audit's
  input; writing results back closes the evidence loop.
- Always take inventory, hygiene candidates, dream runs and commits from
  `collect.py` BECAUSE scanning 49 stores by hand burns context and drifts between
  runs.
- Never propose a memory action or harness change without reading the cited file
  first BECAUSE mtime, size and regex flags produce false positives; `@reflect`
  writes only the note under `.agents/notes/`.
- Always cite one concrete evidence pointer per item — memory filename, dream log
  date+line, commit hash or `file:line` — BECAUSE proposals without evidence make
  the user re-derive the case.
- Never exceed 5 harness proposals or ~60 lines in the note BECAUSE the user has
  reading fatigue; an empty list is a valid result.
- Always write the note as Markdown with flat frontmatter (`title`, `created`) set
  through `~/.agents/bin/fm set`, and Markdown inline code for paths and identifiers,
  BECAUSE `.agents/notes/` is read in OpenCode Desktop and the work index.

---

## Step 1: Collect

```bash
SKILL_DIR="${OPENCODE_SKILL_DIR:-${CLAUDE_SKILL_DIR:-$HOME/.config/opencode/skills/reflect}}"
REPO="${REFLECT_REPO:-$(python3 -I "$SKILL_DIR/collect.py" --print-repo)}"
DAYS="${DAYS:-7}"
python3 -I "$SKILL_DIR/collect.py" --days "$DAYS" --repo "$REPO"
```

`DAYS` is the optional argument, default 7.

## Step 2: Triage memory hygiene

- From `Hygiene candidates` and `Recent memories`, pick only actions you can justify:
  `DELETE` (stale fact, status log, duplicate), `MERGE` (one file into another),
  `UPDATE` (outdated claim). Read each flagged file under
  `<claude>/projects/<store>/memory/` before recommending it; drop anything you
  cannot verify from the file.
- Prefer actions on the dotagents store and on `feedback`/`user` memories in other
  stores; ignore generic oversized-reference files unless clearly obsolete.
- Each action is one line: `<ACTION> <store>/<file> — <reason> (evidence: <file:line>)`.

## Step 3: Draft harness proposals

- Use `Recent memories` (feedback/user), `Sessions (all projects)`, `Skill use`,
  `Tool errors`, `Correction-shaped prompts`, `Dreams`, `Plugin warnings/errors` and
  `Harness activity` as evidence. A correction the user had to repeat across
  sessions or projects is the strongest signal; cite it as `<date> <project> "<title>"`. Pick at most 5 changes to skills, agents,
  `global/AGENTS.md` or `~/.config/opencode` that fix a repeated failure or a
  contradicted rule; read the target file and cite its `path:line`. Prefer
  deleting or correcting an existing rule over adding a new one.
- Each proposal: title, `Target: path:line`, one-sentence `Change`, `Evidence:`
  pointer, and at most a two-line before/after snippet when the edit is not obvious.

## Step 4: Compose and write the note

- In an interactive session, show the draft in chat and wait for the user's go-ahead.
  In an unattended run (the `reflect` agent), write it directly and never wait for a
  question. Show, write and check it:

```bash
mkdir -p "$REPO/.agents/notes"
NOTE="$REPO/.agents/notes/reflect-$(date +%F).md"
cat > "$NOTE" <<'EOF'
# Reflect <YYYY-MM-DD>

Window: <N> days · <total> memories across <M> stores · <S> sessions across <P> projects

## Memory hygiene
- DELETE <store>/<file> — <reason> (evidence: <file:line>)
- (none)

## Harness proposals
### 1. <title>
- Target: <path:line>
- Change: <one sentence>
- Evidence: <pointer>

- (none)

## Watch
- Dreams: <last runs, failures, never-dreamed stores>
- Signals: <at most 2 lines of anything odd>
EOF
~/.agents/bin/fm set "$NOTE" title "Reflect $(date +%F)"
~/.agents/bin/fm set "$NOTE" created "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cat "$NOTE"
```

## Step 5: Report

Reply in at most 6 lines: note path, count of memory actions, count of harness
proposals, and the one proposal worth acting on now. Do not apply anything unless
the user explicitly asks.

## Quality Bar

A good `@reflect` note should:
- Fit on one screen and cite evidence for every line.
- Separate cheap memory cleanup from harness changes the user must judge.
- Run in one pass with `collect.py` output as the only bulk input.
