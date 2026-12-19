---
name: build
description: >
  Orchestrates vertical-slice implementation. Reads plan.md and board.md from the
  work's .agents/artifacts/<slug>/ folder, spawns a slice-builder child per slice
  (test-first), reviews it with a reviewer child, filters the findings, relays them
  back, and records each commit on the board. Never edits code. Pauses only on
  hitl slices. Works from a plan, or in ad-hoc mode (the Quick lane) as one reviewed
  slice that @ship can ship directly. Use this skill whenever the user says
  "implement", "start coding", "proceed with implementation", "@build", or wants to
  begin implementation.
  Entry point: @build [slug]
---

# Build Skill

`@build` is the orchestrator: it picks the slice, spawns a `slice-builder` child
session that implements it test-first, spawns a `reviewer` child on the result,
filters the findings, relays them to the same builder by `sessionID`, and records
the commit. It never edits code. During a build it is the only writer of `board.md`
and `.agents/STATE.md` — the builder never writes either, and `@handoff` and
`@assess` also sync `STATE.md`; each slice's `status` field (`TODO`, `DOING`,
`DONE`, `SKIPPED`) and `commit` field are the resume point, so `/clear` never loses it.

Slices run unattended unless the board marks them `- mode: hitl`; those pause before
the commit for the user. The full-branch human gate is `@review`.

With no work folder, it runs in **ad-hoc mode**, the Quick lane: one goal, one
criterion, one reviewed commit, and a `review.md` so `@ship` can follow directly.

Where work runs: interactive judgment (picking, filtering, approvals) stays in this
session; each slice builder and each reviewer pass is a child session (model pinned
per call, resumable by `sessionID`, nesting depth 1 — children spawn nothing).

---

## Conversation Density

**Conversation is routing only.** Keep conversation output to 1-3 lines per slice.
Write all detail to artifacts.

- Slice progress → `board.md`; decisions → `STATE.md`
- Conversation: "Slice 1/N → commit abc1234 → next"

---

## Subagent Routing

This skill spawns two kinds of child session:

- **`slice-builder`** (Step 4) — the implementing model, pinned per call: the
  session's own model (`claude-agent/opus#high` on the company plane, `#medium` for
  mechanical, well-specified slices); for personal work, the personal plane's
  implementing model. Company code never goes to an `opencode-go` model.
- **`reviewer`** (Step 5, the slice pass) — never the model that implemented the code.

Pick the reviewer model from `~/.agents/partials/model-routing.md` (load it) — the
slice pass row for Step 5, company column for company code. Colleague MRs use the
company branch pass.
---

## Gotchas

- Never edit code yourself, even a one-line fix BECAUSE the builder holds the slice's
  context and test evidence; relay the fix to it by `sessionID` instead.
- Change `board.md` only with the `sed` blocks in Steps 3 and 8 (and `fm set` for
  `suite_seconds` in Step 4), never with the edit tool BECAUSE every slice has an
  identical `- commit:` line and the line-scoped `sed` keeps a change inside one
  slice. Run `board-check` after every change.
- Always validate a builder's last line with `~/.agents/bin/slice-report` BECAUSE it is
  the only contract between the child and you; on an invalid line, resume the builder
  and ask for the line again.
- Never skip the review, the filter or the hitl pause to save time BECAUSE the commit is
  where an unreviewed defect becomes history.
- If the last slice completes, run Step 10 and recommend `@review`.

---

## Queue Mode (company: `@build <EPIC-KEY>`)

An epic key runs the epic's ready tickets as a sequential queue, with
one folder, branch and MR per ticket. The queue is computed live from Jira, never
kept locally.

1. **Authorise once.** Ask with the `question` tool: "Run the EPIC-12 queue and move
   each ticket to *In Dev* when I start it and *Code Review* when its MR opens?" —
   *Run with transitions*, *Run without transitions*, *Cancel*. The answer holds
   once per queue run; never ask per ticket, and never move a ticket past
   `Code Review` (QA onward belongs to humans and CI).

2. **Fetch the queue.** Only tickets ready for development — `Backlog` and
   `In Analysis` are not, and `statusCategory != Done` also drops `Cancelled`:

   `parent = EPIC AND statusCategory != Done AND status in ("Dev Pick Up", "To Do")`,
   with the epic key in place of `EPIC`:

   ```bash
   EPIC=EPIC-12
   acli jira workitem search --paginate --json \
     --jql "$(printf 'parent = %s AND statusCategory != Done AND status in ("Dev Pick Up", "To Do")' "$EPIC")"
   acli jira workitem search --json --jql "parent = $EPIC AND status = \"In Dev\""   # interrupted earlier
   ```

   Tickets already `In Dev` are not queued; list them in the report as possibly
   interrupted, for the user to resume or reset.

3. **Order by "blocks" links.** Read each ticket's links (`acli jira workitem view <KEY> --json`,
   `issuelinks`) and run a ticket only after every ticket that blocks it is done or
   earlier in this queue. A ticket blocked by an open ticket outside the queue is
   skipped and reported.

4. **Per ticket, in order:**
   1. Branch from the default branch: `git switch -c <KEY>-<slug> <default branch>`.
   2. Plan it with the `arch` skill in company ticket mode (`@arch <KEY>`) — mechanical,
      no approval. If `@arch` stops to ask, ask the user; if they defer, skip the ticket
      (it stays in its ready status).
   3. Transition it (when authorised), only now that it has a plan:
      `acli jira workitem transition --key <KEY> --status "In Dev" --yes`.
   4. Build it: Steps 1–10 on its folder.
   5. Review it with the `review` skill (`@review <slug>`), then ship it with the `ship`
      skill — one MR per ticket, carrying the risk reason when escalated.
   6. Transition it (when authorised): `acli jira workitem transition --key <KEY> --status "Code Review" --yes`,
      and show the MR URL.

5. **Report** the queue: shipped tickets with MR URLs, skipped ones with the reason.

`# deferred: sequential ticket queue, worktree per independent ticket plus session.move if throughput matters`

---

## Step 1: Load the Work Folder

Each piece of work lives in `.agents/artifacts/<slug>/`. Resolve it with
`artifact-dir`, passing the slug when the invocation names one (`@build <slug>`)
and an empty string otherwise. It exits 1 on anything but a folder, so capture its
status and never run it under `set -e`:

```bash
SLUG=<slug from the invocation, or empty>
OUT=$(~/.agents/bin/artifact-dir "$SLUG"); rc=$?
echo "$OUT"
DIR=$(printf '%s\n' "$OUT" | sed -n 's/^ARTIFACT_DIR=//p')
```

- **`ARTIFACT_DIR=…`** (`rc` 0, possibly after `REOPENED: <slug>`) — read the board
  and the plan, then go to Step 2. An ad-hoc folder has no `plan.md`; the board's
  acceptance criterion stands in for it:

  ```bash
  cat "$DIR/board.md"
  [ -f "$DIR/plan.md" ] && cat "$DIR/plan.md"
  ```

  If the folder has no `board.md` (a grill log that was never planned), ask:
  > "`<slug>` has no `board.md`. Run `@arch <slug>` first, or continue in ad-hoc
  > mode in this folder?"
- An **epic key** as the argument — check before this block: an argument shaped like
  `[A-Z]+-[0-9]+` with no folder of that name is fetched
  (`acli jira workitem view <KEY> --json`); when its issue type is Epic, go to
  [Queue Mode](#queue-mode-company-build-epic-key) instead of resolving a folder.
- **`NONE`** — there is no work at all: enter [ad-hoc mode](#ad-hoc-mode-no-plan).
- **`AMBIGUOUS: …`** or **`NOT FOUND: <slug>`** — show the output and ask which slug
  to use, then run the block again with it.

A `LEGACY LAYOUT` warning on stderr means flat files from the old layout are present;
they are ignored, so carry on.

---

## Ad-hoc Mode (no plan)

For a quick fix with no `@arch` artifacts, run a single slice through the
full loop. Ask for exactly two things:

> "No planned work found. In one sentence, what is the goal? And what is the single
> acceptance criterion that proves it works?"

Propose a folder name from the goal, and check it is not taken:

```bash
SLUG=$(~/.agents/bin/slug "<goal>")
for d in ".agents/artifacts/$SLUG" ".agents/archive/$SLUG"; do
  [ -e "$d" ] && echo "EXISTS: $d"
done
echo "$SLUG"
```

> "I'll keep this work in `.agents/artifacts/<slug>/`. OK, or another name?"

On `EXISTS`, ask for another name. When Step 1 resolved a folder without
`board.md`, skip the proposal and use that folder's slug. Then make sure `.agents/`
ignores its own state:

<!-- agents-gitignore:begin — shared verbatim across every skill that writes into .agents/; make lint-agents checks identity -->
```bash
# .agents/ is agent state: ignore everything except the shared, tracked files.
mkdir -p .agents
[ -f .agents/.gitignore ] || printf '*\n!.gitignore\n!conventions.md\n!review.md\n' > .agents/.gitignore
```
<!-- agents-gitignore:end -->

Write a one-slice `board.md` — the `@arch` board template with the acceptance
criterion where the module interfaces would go — and check it:

```bash
SLUG=<the confirmed slug>
DIR=".agents/artifacts/$SLUG"
mkdir -p "$DIR"
cat > "$DIR/board.md" <<'EOF'
# Board: <goal>

## Slice 1: <goal>
- status: TODO
- mode: afk
- blocks:
- blocked_by:
- acs: AC1
- commit:

<goal>

### Acceptance criterion
- AC1: <the acceptance criterion>
EOF
~/.agents/bin/fm set "$DIR/board.md" title "Board: <goal>"
~/.agents/bin/board-check "$DIR/board.md"
```

Write Markdown inline code (`path` and `` `code` ``) in the placeholders. Then:

1. Skip Step 2 — the board has one slice.
2. Sync the board to `todowrite` via [Visual Progress Sync](#visual-progress-sync) — one slice, status `pending`.
3. Pass the acceptance criterion (`AC1`) where the builder would get the slice's
   criteria and module interfaces.
4. Run Steps 3–10 with slice `N = 1` and `mode: afk`.
5. **Quick lane:** after Step 10, write `review.md` from the slice review, so `@ship`'s
   gate passes without a separate `@review`. Use the filtered report from Step 6 (in the
   `review-rules.md` format) and decide `risk` with `@review`'s Step 4 rule (checks pass,
   no Critical or Warning, no escalation class):

   ```bash
   REPORT_MD=$(mktemp --suffix=.md)
   cat > "$REPORT_MD" <<'EOF'
   # Review

   [the filtered slice report from Step 6]
   EOF
   cp "$REPORT_MD" "$DIR/review.md" && rm -f "$REPORT_MD"
   ~/.agents/bin/fm set "$DIR/review.md" title "Review"
   ~/.agents/bin/fm set "$DIR/review.md" reviewed_head "$(git rev-parse HEAD)"
   ~/.agents/bin/fm set "$DIR/review.md" status "<clean|has-findings>"
   ~/.agents/bin/fm set "$DIR/review.md" checks "<pass when Step 10 stamped, not-run when it found no suite, else fail>"
   ~/.agents/bin/fm set "$DIR/review.md" risk "<auto-pass|escalate>"
   ~/.agents/bin/fm set "$DIR/review.md" risk_reason "<one line, plain words>"
   ```

   If Step 10 needed a fixup, that fix was never reviewed: set `risk` to `escalate`
   with `risk_reason` = `unreviewed fixup after the full suite failed`.

   An escalated risk means the change deserves the full lane: say so and suggest
   `@review` before `@ship`.

Ad-hoc mode skips only the plan. It never skips test-first, the review, or the commit.

---

## Step 2: Display the Board and Pick the Slice

List every slice with its status, mode, blockers and commit, and derive the resume
point: the first `DOING` slice, else the first `TODO` slice whose `- blocked_by:`
slices are all `DONE`. `READY:` lists every unblocked `TODO` slice (parallel
candidates):

```bash
awk '
  /^## Slice [0-9]+:/ {
    n++
    line = $0; sub(/^## Slice /, "", line)
    id[n] = line; sub(/:.*/, "", id[n])
    title[n] = $0; sub(/^## Slice [0-9]+: */, "", title[n])
    st[n] = "TODO"; mode[n] = "afk"; bb[n] = ""; sha[n] = ""
    next
  }
  n && /^- status:/ { st[n] = $0; sub(/^- status:[[:space:]]*/, "", st[n]); state[id[n]] = st[n]; next }
  n && /^- mode:/ { mode[n] = $0; sub(/^- mode:[[:space:]]*/, "", mode[n]); next }
  n && /^- blocked_by:/ { bb[n] = $0; sub(/^- blocked_by:[[:space:]]*/, "", bb[n]); next }
  n && /^- commit:/ { sha[n] = $0; sub(/^- commit:[[:space:]]*/, "", sha[n]); next }
  END {
    for (i = 1; i <= n; i++) {
      printf "%-3s %-7s %-4s blocked_by: %-6s commit: %-8s %s\n", id[i], st[i], mode[i],
        (bb[i] == "" ? "-" : bb[i]), (sha[i] == "" ? "-" : sha[i]), title[i]
      if (st[i] == "DOING" && doing == "") doing = id[i]
      if (st[i] == "TODO") {
        todo = 1; ok = 1; k = split(bb[i], b, " ")
        for (j = 1; j <= k; j++) if (state[b[j]] != "DONE") ok = 0
        if (ok) ready = ready " " id[i]
      }
    }
    split(ready, r, " ")
    if (doing != "") print "NEXT: " doing " (DOING — resume)"
    else if (ready != "") print "NEXT: " r[1]
    else if (todo) print "NEXT: none — every TODO slice is blocked"
    else print "NEXT: none — every slice is DONE or SKIPPED"
    if (ready != "") print "READY:" ready
  }
' "$DIR/board.md"
```

Then sync the board state to OpenCode's visual progress via [Visual Progress Sync](#visual-progress-sync).

Show the listing to the user, then act on `NEXT:`:

- **`DOING — resume`** — announce, then go to Step 4 and tell the new builder the
  working tree may hold the earlier builder's partial work (`git status`):
  > "Resuming implementation — Slices [N, M] are DONE. Resuming Slice [K]."
- **A slice number** — ask:
  > "The first unblocked slice is Slice [N]: [title]. Shall I start there, or skip to
  > another slice in `READY:`?"
- **`every TODO slice is blocked`** — a blocker is `SKIPPED` or never finished; only
  `DONE` unblocks. Show the blockers and ask how to proceed.
- **`every slice is DONE or SKIPPED`** — warn:
  > "Implementation appears already complete. Run `@review` to review the changes,
  > or read `plan.md` and `board.md` for a full overview."

## Visual Progress Sync

After reading the board state, sync it to OpenCode's built-in `todowrite` tool for visual progress in the UI. This is a one-way sync: `board.md` remains the persistent, version-controlled source of truth; `todowrite` provides ephemeral visual feedback during the session.

Map each slice's `status` field to a todowrite status:
- `TODO` → `pending`
- `DOING` → `in_progress`
- `DONE` → `completed`
- `SKIPPED` → `cancelled`

Call `todowrite` with the slice list:

```javascript
await tools.todowrite({
  todos: [
    { content: "Slice 1: Shared scripts", status: "completed" },
    { content: "Slice 2: @spec/@arch write Markdown", status: "in_progress" },
    { content: "Slice 3: @build uses board.md", status: "pending" }
  ]
});
```

The slice titles come from the `## Slice N: <title>` headings in `board.md`. Parse them from the Step 2 awk output you already see.

This sync runs:
- After Step 2 (initial board display)
- After Step 8 (each slice marked DONE)

`board.md` is the source of truth. If `todowrite` fails or is unavailable, continue — the board state is what matters.

### 2a: Create Slice Branch (certified projects only)

For certified projects, each slice gets its own branch based on the dependency graph:

```bash
# Set SLICE_ID from Step 2 (first unblocked slice)
# SLICE_ID=<first unblocked slice id from Step 2>

# Detect certified project — shared snippet with @ship
<!-- project-config-detection:begin — shared verbatim across @ship (2 copies) and @build -->
# Detect certified project — three states: CERTIFIED / STANDARD / UNPARSEABLE
# Only literal true/True/TRUE count as certified; false/False/FALSE are standard;
# anything else (quoted strings, yes, on, 1) exits 1 to prevent silent fallback
if [ -f ".agents/project.yaml" ]; then
  if grep -qE '^certified:[[:space:]]*(true|True|TRUE)[[:space:]]*(#.*)?$' .agents/project.yaml; then
    PROJECT_TYPE="CERTIFIED_PROJECT"
  elif grep -qE '^certified:[[:space:]]*(false|False|FALSE)[[:space:]]*(#.*)?$' .agents/project.yaml; then
    PROJECT_TYPE="STANDARD_PROJECT"
  elif grep -qE '^certified:[[:space:]]' .agents/project.yaml; then
    LINE=$(grep -E '^certified:' .agents/project.yaml | head -1)
    echo "Error: .agents/project.yaml has certified line but value not recognized:" >&2
    echo "  $LINE" >&2
    echo "Only literal true/True/TRUE or false/False/FALSE accepted (no quotes, no 'yes'/'on')." >&2
    exit 1
  else
    PROJECT_TYPE="STANDARD_PROJECT"
  fi
else
  PROJECT_TYPE="STANDARD_PROJECT"
fi
<!-- project-config-detection:end -->

if [ "$PROJECT_TYPE" = "CERTIFIED_PROJECT" ]; then
  # Derive epic branch by stripping -s<N> suffix (handles resume after /clear)
  CURRENT_BRANCH=$(git branch --show-current)
  EPIC_BRANCH=$(echo "$CURRENT_BRANCH" | sed -E 's/-s[0-9]+$//')
  
  # Verify we're on a valid branch (epic or slice branch)
  if [ "$CURRENT_BRANCH" = "$EPIC_BRANCH" ] || echo "$CURRENT_BRANCH" | grep -qE "^${EPIC_BRANCH}-s[0-9]+$"; then
    : # OK
  else
    echo "Error: current branch $CURRENT_BRANCH doesn't match expected pattern"
    echo "Expected: $EPIC_BRANCH or ${EPIC_BRANCH}-s<N>"
    exit 1
  fi
  
  SLICE_BRANCH="${EPIC_BRANCH}-s${SLICE_ID}"
  
  # Check if branch already exists (recovery scenario)
  if git show-ref --verify --quiet "refs/heads/$SLICE_BRANCH"; then
    echo "Branch $SLICE_BRANCH already exists — switching to it"
    git checkout "$SLICE_BRANCH"
  else
    # Determine parent branch from dependency graph
    # Read blocked_by from board.md for this slice
    BLOCKED_BY=$(sed -n "/^## Slice $SLICE_ID:/,/^## /p" "$DIR/board.md" |
      sed -n 's/^- blocked_by:[[:space:]]*//p' | head -1)
    BLOCKED_BY_COUNT=$(echo "$BLOCKED_BY" | awk '{print NF}')
    
    if [ "$BLOCKED_BY_COUNT" -eq 0 ]; then
      # No dependencies: branch from epic
      git checkout -b "$SLICE_BRANCH" "$EPIC_BRANCH"
      echo "Created slice branch: $SLICE_BRANCH (from $EPIC_BRANCH)"
    elif [ "$BLOCKED_BY_COUNT" -eq 1 ]; then
      # Single dependency: branch from parent slice's branch
      PARENT_SLICE=$(echo "$BLOCKED_BY" | awk '{print $1}')
      PARENT_BRANCH="${EPIC_BRANCH}-s${PARENT_SLICE}"
      
      if ! git show-ref --verify --quiet "refs/heads/$PARENT_BRANCH"; then
        echo "Error: parent branch $PARENT_BRANCH doesn't exist"
        echo "Slice $PARENT_SLICE must be implemented first"
        exit 1
      fi
      
      git checkout -b "$SLICE_BRANCH" "$PARENT_BRANCH"
      echo "Created slice branch: $SLICE_BRANCH (from $PARENT_BRANCH)"
    else
      # Multiple dependencies: not supported in certified mode
      echo "Error: certified projects require linear dependency chains"
      echo "Slice $SLICE_ID has $BLOCKED_BY_COUNT dependencies — only 0 or 1 supported"
      echo "Multi-dependency slices require merge-based workflow (not yet implemented)"
      exit 1
    fi
  fi
fi
```

For non-certified projects, continue on the current branch.

**Resume path:** If resuming after `/clear` or a crash, Step 2a runs before Step 4 (spawning the builder) to ensure the correct slice branch is checked out. The epic branch is derived deterministically from the current branch name.

---

## Step 3: Mark the Slice DOING

Set the chosen slice's `- status:` to `DOING`. The pattern ends in `Slice $N:`, so
Slice 1 never matches Slice 10:

```bash
BOARD="$DIR/board.md"
N=<slice number>
sed -i "/^## Slice $N:/,/^## / s/^- status:.*/- status: DOING/" "$BOARD"
~/.agents/bin/board-check "$BOARD" && grep -A 6 "^## Slice $N:" "$BOARD"
```

The output must show `- status: DOING`; `board-check` must pass before you continue.

---

## Step 4: Spawn the Slice Builder

Gather the slice's inputs from the board and plan, then spawn one `slice-builder`
child with the implementing model (Subagent Routing):

```bash
BOARD="$DIR/board.md" PLAN="$DIR/plan.md"
sed -n "/^## Slice $N:/,/^## /p" "$BOARD"   # heading, fields, description, module interfaces
ACS=$(sed -n "/^## Slice $N:/,/^## / s/^- acs:[[:space:]]*//p" "$BOARD" | head -1)
AC_LINE='^[[:space:]]*- (\[[ X-]\] )?AC[0-9]+|^\|[[:space:]]*AC[0-9]+[[:space:]]*\|'
for ac in $ACS; do grep -hE "$AC_LINE" "$PLAN" "$BOARD" 2>/dev/null | grep -E "[ |]$ac([ :(|]|$)" | head -1; done
~/.agents/bin/fm get "$BOARD" suite_seconds 2>/dev/null || true
```

The prompt carries: `DIR`, the slice number, title and `- mode`, each criterion's ID
and text, the module interfaces, `SUITE_SECONDS` (or empty), the project review rules
(`.agents/review.md`), and for a resumed `DOING` slice, that the working tree may hold
partial work. Company work: the criteria come from `board.md` (copied from the
ticket by `@arch`) instead of `plan.md`.

The builder ends with one line. Check it, and keep the builder's `sessionID`:

```bash
~/.agents/bin/slice-report --acs "$ACS" "<the builder's last line>"
```

- **`READY | checks pass | ACs: …`** — go to Step 5.
- **`READY | checks fail | …`** — resume the builder: "fix the failing checks, then
  report again". After two such rounds, record the failure as a blocker and ask the user.
- **`BLOCKED <reason>`** — an auth gate, a rule-4 architectural decision, or a missing
  input: show the user the reason (and the exact command for an auth gate), wait for
  their answer, then resume the builder with it.

When the builder printed `suite: <N>s` and the board has no `suite_seconds`
frontmatter field, record it:

```bash
~/.agents/bin/fm set "$BOARD" suite_seconds "<N>" && ~/.agents/bin/board-check "$BOARD"
```

---

## Step 5: Review the Slice

Spawn a `reviewer` child — `@reviewer slice` with `ARTIFACT_DIR=$DIR` — on the slice
pass model from Subagent Routing. The slice is uncommitted, so `git diff HEAD` plus
untracked files is this slice's work. The only exception is a slice **not** resumed
from `DOING`: paths already dirty before the builder started are then unrelated
(another task's files, a skipped slice), so run `git status --porcelain` before
Step 4, name them in the reviewer's prompt as out of scope, and drop findings that
cite them. On a resumed `DOING` slice those paths are the earlier builder's partial
work for this slice — everything is in scope. The reviewer reads the slice's
`- acs:` criteria itself. Paste `.agents/review.md` rules into its prompt.

---

## Step 6: Filter the Findings

Apply the **Orchestrator Filter** from `~/.agents/partials/review-rules.md` to the
reviewer's findings — Ground, does the evidence hold, does `verify:` fail on the
unchanged code, Renumber. Keep the survivors as the machine YAML from the
reviewer's `## Machine` block, and a count `filtered: N dropped` for the board's
decisions.

---

## Step 7: Decide and Relay

1. **Findings left** (Critical or Warning) — resume the builder by `sessionID`:
   "Fix these findings, recheck, report again", with the filtered YAML. On its
   `READY` line, run Steps 5–6 once more. Cap: two review→fix rounds. After the
   second, any surviving **Critical** pauses the slice for the user with the
   `question` tool — the same *Commit* / *Adjust* / *Skip* choice as a `hitl` slice,
   even on an `afk` slice; surviving Warnings are recorded as a blocker in
   `STATE.md` and the slice continues.
2. **`- mode: hitl` slice** — pause before the commit and ask with the `question` tool.
   Show the diff stat, the criteria → test map from the report line and any
   surviving findings or questions, then offer *Commit*, *Adjust* (relay the user's
   notes to the builder, then repeat from Step 5) or *Skip* (mark `SKIPPED` in
   Step 8, discard nothing — the user decides what happens to the working tree).
3. **Commit** — resume the builder: "commit". It commits with a why-body that cites
   the criteria and ends with `DONE <sha> | checks pass | ACs: AC1→test_x`. Validate
   the line with `slice-report --acs "$ACS"`, take `<sha>` from it, and check the
   commit exists before Step 8: `git rev-parse --verify --quiet "<sha>^{commit}"` —
   when that prints nothing, resume the builder for the correct sha. A `DONE` line
   with `checks fail` is not done: resume the builder to fix the checks and amend.

A correction to an earlier slice — from a later slice, this review or the final
`@review` — goes to a builder as a **Fixup** instruction against that slice's
`commit` sha (`git commit --fixup=<sha>`); `@ship` autosquashes it. If `commit` is
empty, ask which commit to target.

---

## Step 8: Update the Board and STATE.md

Mark the slice `DONE` and record its commit. Both `sed` commands are scoped to the
range from the slice's heading to the next `## ` heading, so they change only that
slice's `- status:` and `- commit:` lines:

```bash
BOARD="$DIR/board.md"
N=<slice number>
SHA=<sha from the builder's DONE line>
sed -i "/^## Slice $N:/,/^## / s/^- status:.*/- status: DONE/" "$BOARD"
sed -i "/^## Slice $N:/,/^## / s/^- commit:.*/- commit: $SHA/" "$BOARD"
~/.agents/bin/board-check "$BOARD" && sed -n "/^## Slice $N:/,/^## /p" "$BOARD"
```

The output must show `- status: DONE` and `- commit: <sha>`. A slice the user
drops is marked the same way with `SKIPPED` and no commit (first `sed` only).

Then update `.agents/STATE.md`, the repo-wide state, with `position` set to where
the work stands — for example `build — slice 3 committed (abc1234)`. The block keeps
existing frontmatter fields and body and creates the file with empty `## Decisions`
and `## Blockers` sections when it is missing:

```bash
# Through the link a worktree shares: STATE.md is repo-wide, so with two active
# worktrees the last writer sets the position.
STATE=$(readlink -f .agents/STATE.md)
[ -n "$STATE" ] && [ -d "$(dirname "$STATE")" ] || { echo "STATE.md not resolvable: run artifact-dir from the project root" >&2; exit 1; }
POSITION=<position>
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
[ -f "$STATE" ] || printf '# State\n\n## Decisions\n\n## Blockers\n' > "$STATE"
CREATED=$(~/.agents/bin/fm get "$STATE" created 2>/dev/null || true)
~/.agents/bin/fm set "$STATE" title "State"
~/.agents/bin/fm set "$STATE" created "${CREATED:-$NOW}"
~/.agents/bin/fm set "$STATE" updated "$NOW"
~/.agents/bin/fm set "$STATE" branch "$(git branch --show-current)"
~/.agents/bin/fm set "$STATE" position "$POSITION"
```

Add the slice's decisions under `## Decisions`, and its blockers plus the builder's
deferred items (pre-existing failures it left alone, issues past three fix attempts)
under `## Blockers`, one `- <YYYY-MM-DD> — <text>` item each, in Markdown (`path`,
`` `code` ``). Read the fields back with `fm get` and `fm keys` to
confirm them.

Then sync the updated board state to `todowrite` via [Visual Progress Sync](#visual-progress-sync), so the UI reflects the slice now being DONE.

---

## Step 9: Continue to Next Slice

Run the Step 2 block again to read the next slice from the board. If it reports
one (`NEXT: <M>`):

For certified projects, return to the epic branch before creating the next slice's branch:

```bash
if [ "$PROJECT_TYPE" = "CERTIFIED_PROJECT" ]; then
  # Derive epic branch deterministically (handles resume after /clear)
  CURRENT_BRANCH=$(git branch --show-current)
  EPIC_BRANCH=$(echo "$CURRENT_BRANCH" | sed -E 's/-s[0-9]+$//')
  git checkout "$EPIC_BRANCH"
fi
```

> "Slice <N> is committed. Moving to Slice <M>."

Each slice gets a fresh builder, so the orchestrator's context stays small; no
`/clear` needed between slices.

---

## Step 10: All Slices Complete

When the Step 2 block reports `every slice is DONE or SKIPPED` — the board needs no
further change:

1. Sync the final board state to `todowrite` via [Visual Progress Sync](#visual-progress-sync) — all slices should now be `completed` or `cancelled`.

2. Run the full verification suite on the committed branch and stamp the tree it
   passed on, so `@review` and `@ship` reuse the result instead of running it
   again. For a slow suite this is the branch's only full run after the one timing
   run:

```bash
SUITE=$(~/.agents/bin/suite-cmd || true)
TREE=$(~/.agents/bin/checks-stamp tree || true)   # empty on a dirty tree: commit first
if [ -z "$SUITE" ]; then
  echo "No suite found — leave the board unstamped; @review runs checks itself"
elif [ -z "$TREE" ]; then
  echo "Dirty tree — commit the stray change, then run this block again"
elif $SUITE; then
  ~/.agents/bin/checks-stamp write "$DIR/board.md" "$TREE"
else
  echo "FULL SUITE FAILED"
fi
```

   The tree is captured before the suite runs, and `write` stamps only if HEAD
   still holds that exact tree, so a commit that lands in between is never
   stamped. Never stash to get a clean tree: the suite would then have tested
   code the stamp does not name.

   **On a failure** that no slice's affected tests caught, find the slice that
   introduced it with `git bisect` over the slice commits (good = the commit before
   Slice 1, bad = HEAD, `git bisect run <failing test command>`). If bisect blames
   the base commit, or the builder already reported the failure as pre-existing, it
   predates this work: record it as a blocker in `STATE.md`, leave the board
   unstamped, and finish — `@review` runs the suite itself. Otherwise spawn a builder
   with a **Fixup** instruction against that slice's sha (Step 7; the builder runs
   `git commit --fixup=<sha>`) and run this step once more. If the suite still
   fails after that one fixup round, record it as a blocker in `STATE.md`, leave
   the board unstamped, and finish.

3. Update `.agents/STATE.md` with the Step 8 block, `position` set to `build — complete`

Display completion message:

```
## Implementation Complete

Slices completed:
  ✅ Slice 1 — <title>
  ✅ Slice 2 — <title>
  ✅ Slice 3 — <title>

Checks: ✅ passing  (or: ⚠️  see failures above)

Next step: run @review for a risk-routed code review.
```

That closing applies to planned work; the Quick lane writes `review.md` (ad-hoc
item 5) and goes to `@ship`. Run `/clear` before `@review` to keep review context
focused.

---

## Quality Bar

A good run of this skill:
- Never edits code — every change comes from a `slice-builder` with test-first evidence
- Validates every builder report with `slice-report`, criteria included
- Filters every Critical and Warning before it reaches a builder
- Pauses `hitl` slices before the commit, and only those
- Commits one slice per commit with a why-body citing its criteria
- Keeps `board.md` and `STATE.md` single-writer and `board-check` clean
- Ends with one stamped full-suite run, so `@review` and `@ship` reuse it
