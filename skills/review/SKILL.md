---
name: review
description: >
  Review a branch or a colleague's MR with the user: the reviewer agents run in the
  background while you walk the user through the three to five places that matter, then
  you show the findings, then ask about shipping or posting. Use for "review my branch",
  "check my changes", "code review", "review !123", "what did I change".
  Entry point: @review [slug | TICKET-KEY | !<MR>]
---

# Review

One review per branch. The user judges the places that matter before seeing any finding,
because findings shown first decide what they look at.

## Gotchas

- Never show or hint at a reviewer finding before the walk ends BECAUSE it anchors the user.
  When the reviewers return early, hold the results.
- Never post, push or fix without an explicit yes BECAUSE the user owns the verdict.
- Never review with the model that wrote the code; take the model from
  `~/.agents/partials/model-routing.md` and pass it on every call.
- Print "Checks: pass" only when this run or a matching stamp shows it.

## Step 1: What is under review

**Own branch:**

```bash
~/.agents/bin/artifact-dir "<slug or ticket key, or empty>"   # sets DIR and REPO
cd "$REPO" && BASE=$(~/.agents/bin/base-branch --commit) && git diff --stat "$BASE" && git ls-files --others --exclude-standard
```

Without a work folder, review the current repo's branch and skip Step 6's file. Read the
criteria and approach from `board.md`, and `.agents/review.md` when the repo has one.

**Colleague's MR (`!<N>`):** read it with `glab mr view <N>`, `glab mr diff <N>` and its
existing discussions. Leave the user's working tree alone. Skip Steps 3 and 6.

Name this session, keeping the key or topic its thread already uses:
`~/.agents/bin/thread name "<KEY or topic>: review"`.

## Step 2: Start the reviewers

Spawn them now, so they work while the user does. Give each `REPO`, `BASE`, `DIR` and the
project's review rules:

- **One-slice board, or no board:** one `@reviewer branch` pass.
- **A board from `@arch`:** parallel passes, each told to report only its focus:
  correctness and criteria, with what no test covers; the specialist frames the diff
  touches (none, no pass); architecture and simplification.
- **Colleague's MR:** one `@reviewer !<N>` pass.

Then settle the checks. Run the suite only when the stamp is stale, and follow the
project's limits on heavy local runs:

```bash
~/.agents/bin/checks-stamp check "$DIR/board.md" "$DIR/review.md" || $(~/.agents/bin/suite-cmd)
```

For a colleague's MR, read the pipeline status instead.

## Step 3: Tests that add nothing

Look at the tests this branch adds; existing tests are not up for removal. A test earns
its place when it would catch wrong behaviour, a broken contract or a past bug. List the
ones that only check a mock, an internal detail or a path another test already covers,
with one reason each, and ask which to remove. Say nothing when there are none.

## Step 4: Walk the places that matter

Pick three to five places; fewer for a small diff. Rank them with
`~/.agents/partials/risk-classifier.md`: where being wrong costs most, where the code
departs from the approach, where the author had to guess. Tests and formatting never
make the list.

First give the size, the checks and the list of places. Then take them **one at a time**:

> **2/4 `app/registry.py:88`**: aliases move before the endpoint confirms the new version.
> If the deploy fails between the two, prod serves the old model under the new alias.
> Is that window acceptable, or should the alias move last?

- Say what the code does and what depends on it, neutrally. Open the diff there when the
  tool is available, otherwise give `file:line`.
- Ask one specific question that only someone who read the code can answer; never "does
  this look right?". Wait for the answer, and discuss it if they want to.
- Note each answer that calls for a change. On "skip", go straight to Step 5.

## Step 5: Findings

When every pass has returned, apply the Orchestrator Filter from
`~/.agents/partials/review-rules.md`. Show what is left, one line each, worst first, marking
what the user already raised. Then what no test covers. Say plainly when there is nothing.

Agree on what to change, from the walk and the findings together. For an own branch, spawn
one `slice-builder` with the agreed list as a Fixup instruction, and run the affected
tests. There is no second review.

## Step 6: Record it

Write `$DIR/review.md`: the report in the Output Format, with a `## Walk` section holding
each place and the user's answer. Then:

```bash
F="$DIR/review.md"
~/.agents/bin/fm set "$F" title "Review"
~/.agents/bin/fm set "$F" reviewed_head "$(git -C "$REPO" rev-parse HEAD)"
~/.agents/bin/fm set "$F" status "<clean | has-findings>"    # has-findings: a Critical or Warning was left unfixed
~/.agents/bin/fm set "$F" checks "<pass | fail | not-run>"
```

## Step 7: Ship or post

**Own branch:** ask with the `question` tool: *Ship it* (continue with the `ship` skill) or
*Not yet*.

**Colleague's MR:** draft one comment per point the user wants to raise, from the walk and
the findings, in the temporary file below, with headings exactly `## <path>:<line> new`,
`## <path>:<line> old` (a removed line) or `## general`. Check the placement, show the
comments, and ask with the `question` tool: *Post*, *Edit*, *Don't post*. Run the second
command only on *Post*:

```bash
~/.agents/bin/mr-post-threads <N> --file /tmp/opencode/mr-<N>.md --dry-run
~/.agents/bin/mr-post-threads <N> --file /tmp/opencode/mr-<N>.md
```

When the user says a place did or did not deserve attention, add the pattern to the repo's
`.agents/review.md`.
