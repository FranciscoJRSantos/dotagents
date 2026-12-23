---
name: ship
description: >
  Check, push and open the merge request for a reviewed branch, and after the merge
  archive its work folder. Use when the user says "ship it", "create MR", "open a merge
  request", "push my branch", or "it's merged".
  Entry point: @ship [slug | TICKET-KEY]
---

# Ship

Runs the checks, confirms the review still matches the code, tidies the commits, pushes
and opens the MR. After the merge, it closes the work.

## Gotchas

- Never commit new work here BECAUSE it would skip the review. On a dirty tree, stop and
  suggest `@build`.
- Never use `--no-verify`, and never force-push without an explicit yes BECAUSE both hide
  something from the people reading the MR.
- Never rewrite commits while someone is reviewing the open MR BECAUSE they lose their
  place. Push the fixes as new commits.
- A check target that does not exist is "skipped", not "failed". One that exits 0 but
  prints errors has failed.

## Step 1: Find the work

```bash
~/.agents/bin/artifact-dir "<slug or ticket key, or empty>"   # sets DIR and REPO
cd "$REPO" && git status --porcelain
~/.agents/bin/base-branch                                     # the MR's target branch
```

`gh` for a GitHub origin, `glab` for GitLab. If the branch's MR is already merged, go to
Step 5. Without a work folder, ship the current branch and skip what needs one.

## Step 2: Gates

**Checks:** `~/.agents/bin/checks-stamp check "$DIR/board.md" "$DIR/review.md"`. On `MATCH`,
reuse the result. Otherwise run lint, types and tests, with the project's own targets
(`make precommit`, or `~/.agents/bin/suite-cmd`) and within its limits on heavy local runs.
On a failure, show the first errors and stop.

**Review:** compare the reviewed code with what is about to ship:

```bash
R=$(~/.agents/bin/fm get "$DIR/review.md" reviewed_head 2>/dev/null || true)
if [ -z "$R" ]; then echo "NO_REVIEW"
elif [ "$(git rev-parse "$R^{tree}" 2>/dev/null)" = "$(git rev-parse 'HEAD^{tree}')" ]; then echo "FRESH"
else echo "STALE"; git diff --stat "$R" HEAD; fi
```

- **`FRESH`**: go on.
- **`STALE`** or **`NO_REVIEW`**: show what was not reviewed and ask: review it, or ship anyway?
- **`status: has-findings`**: show the open findings and ask before going on.

## Step 3: Tidy the commits

Skip this when the open MR is being reviewed. Otherwise fold the fixups:

```bash
GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash "$(~/.agents/bin/base-branch --commit)"
```

When the project asks for one commit per MR, make it one, with a message that
says why and follows the project's format:

```bash
git reset --soft "$(~/.agents/bin/base-branch --commit)" && git commit -m "<message>"
```

The code must not change: check that `HEAD^{tree}` is the same before and after. If the
branch was already pushed, this needs `--force-with-lease`: ask first.

## Step 4: Push and open the MR

Draft the title and description from `templates/mr-description.md`, using the board's
approach, `decisions.md` and `review.md`. Show the target branch, title and description, and
ask with the `question` tool before pushing. Then:

```bash
git push -u origin "$(git branch --show-current)"
glab mr create --title "<title>" --description "<description>" --target-branch "<target>" --assignee @me
gh pr create --title "<title>" --body "<description>" --base "<target>" --assignee @me   # GitHub
```

If an MR already exists, update its description instead of opening another. Record it with
`~/.agents/bin/fm set "$DIR/board.md" mr "<url>"`, and show the URL. The folder stays until
the merge, because review comments may still need it. Without a CLI, push and give the user
the branch and target.

## Step 5: After the merge

Confirm the merge (`glab mr view` or `gh pr view`). With a ticket, offer a short Jira comment:
the MR link and any decision that changed during the review. Then archive:

```bash
P=$(dirname "$(dirname "$DIR")"); S=$(basename "$DIR"); mkdir -p "$P/archive"
[ -e "$P/archive/$S" ] && S="$S-$(date +%Y%m%d-%H%M%S)"
mv "$DIR" "$P/archive/$S"
```

Then close the thread's other sessions: run `~/.agents/bin/thread archive-others --dry-run`,
show the list, and run it without `--dry-run` after a yes.
