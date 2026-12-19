---
name: review
description: >
  Review code changes on the current branch against main with risk-based routing.
  Use this skill whenever the user asks to "review my branch", "check my changes",
  "code review", "review this PR", "what did I change", or any variation of reviewing
  uncommitted or unmerged work. Trigger even if the user just says "can you check
  this branch" or "look at my changes" — they almost certainly want a risk-routed
  code review.
  Entry point: @review [slug | scope]
---

# Review Skill

Risk-routed code review. The reviewer always runs, but risk classification determines
whether the human sees the full report or just a one-line evidence summary. The review
rules, specialist frames, risk classifier, and output format live in shared partials —
do not duplicate them here or in the reviewer.

**This is the HITL point in the factory model.** All implementation (`@build`) runs
autonomously. Only `@review` escalates to the human, and only when risk classification
says so.

---

## Conversation Density

**Conversation is routing only.** Keep conversation output to 1-3 lines.
Write all detail to artifacts. The user reads conversation for decisions, drills into
artifacts for detail.

- Full review report → artifact
- Risk, files by risk and Not covered → conversation (when escalated)
- Conversation: "Files: N | Risk: reason | Checks: <pass|fail|not-run>" (when escalated)
- Conversation: "Review auto-passed. Files: N. Checks: pass" (when clear)
- Print `Checks: ✅` only when Step 1b set `CHECKS=pass` — never from memory or assumption

---

## Subagent Routing

This skill spawns a `reviewer` subagent (Step 3, the branch pass by default, the slice pass for `@reviewer slice`). Never review with the model that
implemented the code.

Pick the reviewer model by pass and plane from `~/.agents/partials/model-routing.md`
(load it) — pass it as the subagent's `model` on every call, never rely on the
agent's default.
---

## Colleague MR (`@review !<N>`)

A teammate's MR skips Steps 1–6: no work folder, no stamp, no risk routing.

1. Spawn `@reviewer !<N>` with the company branch model from
   `~/.agents/partials/model-routing.md` (colleague code is company code), with the
   project rules from Step 2.
2. Write its `## MR comments` section, without that heading line, to
   `.agents/artifacts/mr-<N>/mr-comments.md` (run the `.agents/.gitignore` block in
   Step 6 first), and the full report beside it as `review.md`.
3. Show the user the preamble (files by risk, Not covered) and the comment count,
   then let them edit the file. Never post on your own reading of it.
4. Preview placement — every comment must land as an inline thread; the dry run
   refuses any heading whose line is not in the diff and lists it:

   ```bash
   ~/.agents/bin/mr-post-threads <N> --file .agents/artifacts/mr-<N>/mr-comments.md --dry-run
   ```

5. Ask with the `question` tool: "Post these <K> comments to !<N>?" — options
   *Post*, *Edit more*, *Don't post*. Only an explicit *Post* goes on.
6. Post, show the thread URLs, then archive the folder — only after a clean post
   (a re-run skips what already landed):

   ```bash
   ~/.agents/bin/mr-post-threads <N> --file .agents/artifacts/mr-<N>/mr-comments.md &&
     mkdir -p .agents/archive && mv .agents/artifacts/mr-<N> .agents/archive/
   ```

---

## Step 1: Resolve the Work Folder

The invocation argument (`@review <arg>`) is a **slug** when `.agents/{artifacts,archive}/<arg>` exists, otherwise it is a **scope** (commit, branch, or MR). Resolve the folder first:

```bash
SLUG=<arg if it is a folder, else empty>
OUT=$(~/.agents/bin/artifact-dir "$SLUG"); rc=$?
echo "$OUT"
DIR=$(printf '%s\n' "$OUT" | sed -n 's/^ARTIFACT_DIR=//p')
```

- **`ARTIFACT_DIR=…`** (`rc` 0) — set `ARTIFACT_DIR="$DIR"` and pass it to the reviewer in Step 3. The reviewer reads `plan.md` and `board.md` from this folder for context.
- **`NONE`**, **`AMBIGUOUS: …`**, or **`NOT FOUND: <slug>`** — the argument was a scope, not a slug. Continue without `ARTIFACT_DIR`; the reviewer falls back to its own `artifact-dir` lookup (and skips plan context when unresolved).

A `LEGACY LAYOUT` warning on stderr means flat files from the old layout are present; they are ignored, so carry on.

---

## Step 1a: Select the Scope

Pick one:

- **branch** (default) — the whole branch: from the merge base with the default
  branch through the working tree, including untracked files. Use this for the
  final review before `@ship`.
- **slice** — the current slice only: `git diff HEAD` plus untracked files. Use
  this when reviewing work inside a single `@build` slice.

If the user did not specify a scope, use `branch`.

---

## Step 1b: Checks — Reuse the Stamp or Run the Suite

`@build` stamps the tree its full suite passed on (`checks_passed_tree:` in the
board's frontmatter). Reuse that result when the tree is unchanged; otherwise run
the suite here:

```bash
TREE=$(~/.agents/bin/checks-stamp tree 2>/dev/null || true)   # empty on a dirty tree
if [ -n "${ARTIFACT_DIR:-}" ] && ~/.agents/bin/checks-stamp check "$ARTIFACT_DIR/board.md" "$ARTIFACT_DIR/review.md"; then
  CHECKS=pass                                   # MATCH: reuse, no run
else
  SUITE=$(~/.agents/bin/suite-cmd || true)
  if [ -z "$SUITE" ]; then CHECKS=not-run
  elif $SUITE; then CHECKS=pass
  else CHECKS=fail
  fi
fi
echo "CHECKS=$CHECKS"
```

`not-run` means the project has no suite `suite-cmd` recognises. A `fail` or
`not-run` blocks auto-pass in Step 4.

---

## Step 2: Load Project Review Rules

```bash
cat .agents/review.md 2>/dev/null
```

If it exists, pass its contents to the reviewer. It extends and overrides the
shared `~/.agents/partials/review-rules.md`. The only template for this file is
`templates/review.md.example`.

---

## Step 3: Spawn the Reviewer Passes

Every pass is a `reviewer` subagent with the model from Subagent Routing, the
project review rules from Step 2 pasted into its prompt, and `ARTIFACT_DIR=$DIR`
when Step 1 resolved a folder. The reviewer acquires the diff and the criteria
itself; do not re-run the review in the main context.

- **Slice scope** — one pass: `@reviewer slice`, correctness against the slice's
  criteria plus the security frame when the diff touches it.
- **Branch scope** — 2-3 focused `@reviewer branch` passes, spawned in parallel in
  one message, each told to report only its focus:
  1. **correctness and criteria** — every criterion delivered, logic and error paths,
     plus the **Not covered** list;
  2. **specialist frames** — only the frames the diff touches (security, logic, ML,
     data engineering); skip this pass when it touches none;
  3. **architecture and simplification** — the architecture and yagni partials.

Fewer instructions per pass keep each one sharp, and merged passes find more than
one long pass.

---

## Step 3b: Merge and Filter

You, not the reviewer, decide which findings stand. Apply the **Orchestrator Filter**
from `~/.agents/partials/review-rules.md`. On slice scope there is one pass, so skip
the merge; the other steps still apply. Renumber the survivors and rebuild the
report in the Output Format — human findings, Not covered, Simplification and Praise
when present, Summary, `GATE:` line, then the closing `## Machine` YAML block.

---

## Step 4: Risk Classification

Load the risk classifier partial:

```bash
cat ~/.agents/partials/risk-classifier.md 2>/dev/null
```

Auto-pass needs all three, using the filtered findings from Step 3b:

1. `CHECKS=pass` (Step 1b);
2. no Critical or Warning finding left after the filter;
3. no escalation class or heuristic matched, after learned patterns from
   `.agents/review.md` are applied (classification logic in the partial).

Anything else escalates. Set `RISK` and a one-line `RISK_REASON` naming what
decided it (the failing check, the finding ID, or the class and file).

---

## Step 5: Route the Output

**Auto-pass** — one line in conversation, then write the artifact (Step 6):

```
Review auto-passed. Files: <N>. Checks: pass
```

**Escalated, personal work** — show the user, in this order, before any AI finding
(findings shown first anchor the reader):

```
Files: <N> | Risk: <RISK_REASON> | Checks: <CHECKS>
Files by risk: <escalation-class files first, tests last>
Not covered: <the Not covered list>
Findings: <count by severity> — see review.md
```

**Escalated, company work** (the work folder's frontmatter carries `ticket:` or the
branch holds a Jira key) — show the same one-liner; the team reviews the MR, so
`@ship` writes `risk_reason` and the Not covered list into the MR description.

---

## Step 6: Write the Artifact

Determine the artifact location. When Step 1 resolved a folder (`ARTIFACT_DIR` set), write `review.md` there. Otherwise, derive the slug from the current branch name and write to `.agents/artifacts/<slug>/review.md`, or abort if a slug cannot be derived.

<!-- agents-gitignore:begin — shared verbatim across every skill that writes into .agents/; make lint-agents checks identity -->
```bash
# .agents/ is agent state: ignore everything except the shared, tracked files.
mkdir -p .agents
[ -f .agents/.gitignore ] || printf '*\n!.gitignore\n!conventions.md\n!review.md\n' > .agents/.gitignore
```
<!-- agents-gitignore:end -->

Record the commit that was reviewed, so `@ship` can tell whether the review still
matches HEAD:

```bash
REVIEWED_HEAD=$(git rev-parse HEAD)
```

Derive the status from the reviewer's findings, and the risk from Step 4:

- `STATUS=clean` — no Critical or Warning findings
- `STATUS=has-findings` — any Critical or Warning items present
- `RISK=auto-pass` or `RISK=escalate`
- `RISK_REASON=<one line>` — the escalation class, heuristic or finding that decided
  it (e.g. `touches auth: app/models/session.rb`), or `no escalation class` on auto-pass
  — plain words, no markup or line breaks, because `fm` writes a single-line scalar

### With artifact folder

When `ARTIFACT_DIR` is set, write the Step 3b report at `$ARTIFACT_DIR/review.md`
and store its metadata in the frontmatter with `fm`:

```bash
REPORT_MD=$(mktemp --suffix=.md)
cat > "$REPORT_MD" <<'EOF'
# Review

[paste the merged, filtered report from Step 3b here — human findings first, then ## Machine]
EOF
cp "$REPORT_MD" "$ARTIFACT_DIR/review.md" && rm -f "$REPORT_MD"

~/.agents/bin/fm set "$ARTIFACT_DIR/review.md" title "Review"
~/.agents/bin/fm set "$ARTIFACT_DIR/review.md" reviewed_head "$REVIEWED_HEAD"
~/.agents/bin/fm set "$ARTIFACT_DIR/review.md" status "$STATUS"
~/.agents/bin/fm set "$ARTIFACT_DIR/review.md" checks "$CHECKS"
~/.agents/bin/fm set "$ARTIFACT_DIR/review.md" risk "$RISK"
~/.agents/bin/fm set "$ARTIFACT_DIR/review.md" risk_reason "$RISK_REASON"
```

Check the fields with `~/.agents/bin/fm keys "$ARTIFACT_DIR/review.md"`; they must
include `reviewed_head`, `status`, `checks`, `risk` and `risk_reason`.

When checks passed on a clean tree, stamp the review with the tree captured in
Step 1b, so `@ship` can reuse it. `write` refuses if a commit landed since Step 1b,
and a dirty tree left `TREE` empty — both leave no stamp, which is correct:

```bash
if [ "$CHECKS" = pass ] && [ -n "$TREE" ] && [ -n "${ARTIFACT_DIR:-}" ]; then
  ~/.agents/bin/checks-stamp write "$ARTIFACT_DIR/review.md" "$TREE"
fi
```

The resulting `review.md` has the frontmatter fields `reviewed_head`, `status`,
`checks`, `risk` and `risk_reason` at the top, followed by the report body.
`@ship` reads these fields with `fm`, checks that `reviewed_head` still matches HEAD
(or that only `fixup!` commits follow), and blocks on `status: has-findings`.

If `ARTIFACT_DIR` is not set (the argument was a scope, not a slug), derive the slug from the current branch name and write the review report to `.agents/artifacts/<slug>/review.md`, or abort if a slug cannot be derived.

Run `/clear` before `@ship` to start the ship step in a fresh context window.

---

## Step 7: Learn from Overrides

If the user says the classification was wrong (e.g. "this didn't need review"),
update `.agents/review.md` with the learned pattern:

```markdown
## Learned Patterns

### False positives (don't escalate)
- <file pattern> — <reason> (learned <date>)
```

If the user says something should have been escalated, add it as a false negative.

This is the progressive learning from D2 — auto-learn from review outcomes.
