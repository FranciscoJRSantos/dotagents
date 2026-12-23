---
name: build
description: >
  Implement work through slice-builder child sessions, one commit per slice. Runs a
  board written by @arch, or takes a small change directly (the Quick lane, the default
  for code) and follows it with one review. Use when the user says "implement", "start
  coding", "fix this", "proceed with implementation", "@build".
  Entry point: @build [slug | TICKET-KEY | goal]
---

# Build

You orchestrate: pick the slice, have a `slice-builder` child implement it, record the
commit. You never edit code. The board is the resume point, so a new session can continue
from it, and you are the only writer of `board.md`.

The branch gets **one** review, after the last slice. A slice is reviewed on its own only
when the board says `- review: yes`.

## Gotchas

- Never fix code yourself, even one line BECAUSE the builder holds the slice's context and
  test evidence; resume it by `sessionID`.
- Always check a builder's last line with `~/.agents/bin/slice-report` BECAUSE it is the
  only contract between you. On an invalid line, ask the builder for it again.
- Change `board.md` only with the `sed` blocks below BECAUSE every slice has the same
  `- commit:` line and the range keeps the edit inside one slice.

## Step 1: Find the work

```bash
~/.agents/bin/artifact-dir "<slug or ticket key, or empty>"
```

- **`ARTIFACT_DIR=…`** with a `board.md`: read it and go to Step 2. `REPO=…` is where the
  code is; without it, use the current repo. **Run every git, test and build command in `REPO`.**
- **`ARTIFACT_DIR=…`** without a board: suggest `@arch <slug>`.
- **`NONE`** or **`NOT FOUND`**, or the invocation states a goal: Quick lane.
- **`AMBIGUOUS`**: ask which one, unless the invocation states a new goal.

Name this session, keeping the key or topic its thread already uses:
`~/.agents/bin/thread name "<KEY or topic>: build"`.

### Quick lane

Take the goal from the invocation or the ticket, and state the one criterion that proves
it. Ask only when you cannot tell. If the change meets a Full condition (several repos, a
data or API contract, a production model, patient data, an open decision), say so and
suggest `@spec`; the user decides. Then write a one-slice board:

```bash
~/.agents/bin/artifact-dir --new "$(~/.agents/bin/slug "<KEY and goal>")"   # sets DIR
cat > "$DIR/board.md" <<'EOF'
# Board: <goal>

## Acceptance criteria
- AC1: <the criterion>

## Slice 1: <goal>
- status: TODO
- mode: afk
- blocks:
- blocked_by:
- acs: AC1
- commit:

## Notes
EOF
~/.agents/bin/fm set "$DIR/board.md" title "Board: <goal>"
~/.agents/bin/fm set "$DIR/board.md" ticket "<KEY, or empty>"
~/.agents/bin/fm set "$DIR/board.md" repo "<repo folder, relative to the project's top folder>"
~/.agents/bin/board-check "$DIR/board.md"
```

## Step 2: Branch and slice

Check the branch in `REPO` first. On the default branch, create one named after the ticket
or slug; when the tree has changes that are not this work's, stop and ask.

Next slice: the `DOING` one, else the first `TODO` whose `blocked_by` slices are all
`DONE`. If every remaining slice is blocked, show why and ask. Mirror the slices in
`todowrite`, then mark this one:

```bash
BOARD="$DIR/board.md"; N=<slice number>
sed -i "/^## Slice $N:/,/^## / s/^- status:.*/- status: DOING/" "$BOARD"
~/.agents/bin/board-check "$BOARD"
```

## Step 3: Build it

Spawn one `slice-builder` with this session's own model. The prompt carries `REPO`, `DIR`,
the slice number and title, its text from the board, its criteria word for word, the
board's `## Approach`, `SUITE_SECONDS` (`fm get "$BOARD" suite_seconds`, may be empty), and
for a resumed slice, that the tree may hold partial work.

Validate its last line with `~/.agents/bin/slice-report --acs "<ACs>" "<line>"`:

- **`READY | checks pass | …`**: go on.
- **`READY | checks fail | …`**: resume it to fix them. After two rounds, ask the user.
- **`BLOCKED <reason>`**: show the reason, with the exact command for a login, and resume
  it with the answer.

Record a `suite: <N>s` line with `fm set "$BOARD" suite_seconds <N>`.

**Only with `- review: yes`:** spawn `@reviewer slice` with `REPO` and `DIR`, on the slice
model from `~/.agents/partials/model-routing.md`. Apply the Orchestrator Filter from
`~/.agents/partials/review-rules.md`, and relay what is left to the same builder. One round;
if a Critical survives it, ask the user.

**`- mode: hitl`:** before the commit, show the diff stat and what proves each criterion,
and ask with the `question` tool: *Commit*, *Adjust* or *Skip*.

## Step 4: Commit and record

Resume the builder with "commit". Its line is `DONE <sha> | checks pass | ACs: AC1→test_x`.
Check that the commit exists (`git rev-parse --verify --quiet "<sha>^{commit}"`), then:

```bash
sed -i "/^## Slice $N:/,/^## / s/^- status:.*/- status: DONE/" "$BOARD"
sed -i "/^## Slice $N:/,/^## / s/^- commit:.*/- commit: <sha>/" "$BOARD"
~/.agents/bin/board-check "$BOARD"
```

Deferred items, deviations and blockers go under the board's `## Notes`, one line each. A
slice the user drops is `SKIPPED`, with no commit. Say "Slice 1/3 committed (abc1234)" and
go back to Step 2.

A correction to an earlier slice is a **Fixup** instruction to a builder, against that
slice's sha.

## Step 5: Full suite, once

```bash
SUITE=$(~/.agents/bin/suite-cmd || true)
TREE=$(~/.agents/bin/checks-stamp tree || true)   # empty on a dirty tree: commit first
if [ -z "$SUITE" ]; then echo "NO SUITE"
elif [ -z "$TREE" ]; then echo "DIRTY TREE"
elif $SUITE; then ~/.agents/bin/checks-stamp write "$DIR/board.md" "$TREE"
else echo "SUITE FAILED"
fi
```

The stamp lets `@review` and `@ship` reuse this run. When the project's rules forbid heavy
local runs, run the affected tests only, leave the board unstamped and say so.

On a failure, check whether the base commit fails too. If it does, note it as existing
before this work. Otherwise send one Fixup and run this step again. If it still fails,
note it and stop.

## Step 6: Hand over

- **Quick lane:** continue in this session with the `review` skill.
- **A board from `@arch`:** end with "Next: `@review <slug>`, in a new session".
