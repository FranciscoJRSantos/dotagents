---
name: arch
description: >
  Turn a @spec decision log or a Jira ticket into board.md: the approach, numbered
  acceptance criteria and vertical slices for one repo and one MR. Presents it for
  approval before writing. Full lane only; small changes go straight to @build.
  Entry point: @arch <slug | TICKET-KEY>
---

# Arch

Write one file, `board.md`: how the work will be done, what proves it, and the slices
`@build` runs. One board is one repo and one MR.

## Gotchas

- Never invent a metric, threshold or criterion BECAUSE the build is judged against them.
  Mark it `TBD` and ask.
- Never settle a decision the ticket or log leaves open BECAUSE a plan built on an
  invented decision is worse than no plan. Name it and suggest `@spec`.
- Never plan from the ticket alone BECAUSE tickets go stale. Read the code each criterion
  touches, and say where the two disagree.

## Step 1: Source

```bash
~/.agents/bin/artifact-dir "<slug or ticket key>"
```

- **`ARTIFACT_DIR=…`**: read `decisions.md`. If `board.md` already exists, ask before
  replacing it.
- **`NOT FOUND`** with a ticket key: plan from the ticket alone.
- Anything else: ask which work is meant.

With a ticket key, read the ticket (Atlassian tools, or `acli jira workitem view <KEY> --json`)
and keep its acceptance criteria word for word.

**An epic** becomes tickets, not a board: draft them in the conversation (summary, why,
numbered criteria, what blocks what, each small enough for one MR), and create them only
after an explicit yes. Skip any whose summary already exists under the epic.

Name this session, keeping the key or topic its thread already uses:
`~/.agents/bin/thread name "<KEY or topic>: plan"`.

## Step 2: Approach

Read the modules involved, then decide the approach. Add what the kind of work needs:

| Work | The approach also says |
|---|---|
| ML experiment | hypothesis, what is held constant, baseline, numeric success threshold, what happens if it fails |
| API or data contract | who consumes it, what breaks for them, how they migrate |
| CI/CD or infrastructure | how to see it working in production, how to roll back each step |

**Size:** estimate the new lines of code, without tests, docs and config. Aim for under
400. Above 800, propose a split into several MRs, each useful on its own. Work across
repos gets one board per repo, in its own folder (`<slug>-<repo>`).

## Step 3: Slices

Slices are vertical: each one delivers something that can be checked. One slice is fine.
Mark a slice:

- `- mode: hitl` when the user must see it before it is committed; otherwise `afk`;
- `- review: yes` when it changes a data or API contract, a production model or patient
  data. Only those get their own review; the branch gets one at the end.

Every criterion belongs to at least one slice. Say how each will be proved: a test when
one would catch a bug that matters, otherwise a manual check.

## Step 4: Approve and write

Show the approach, criteria, out of scope, slices and size estimate. Never ask for
approval while a threshold is `TBD`. Wait for a yes, then create the folder if Step 1
found none (`artifact-dir --new "$(~/.agents/bin/slug "<KEY> <summary>")"`) and write `board.md`:

```markdown
# Board: <title>

## Approach
<how, in a few sentences: the modules that change, the interfaces between them, the
decisions that shaped it, and the size estimate>

## Acceptance criteria
- AC1: <testable condition>
- AC2: <testable condition>

## Out of scope
- <what this does not cover>

## Slice 1: <title>
- status: TODO
- mode: afk
- blocks: 2
- blocked_by:
- acs: AC1
- commit:

<what it delivers, the files and public interfaces it touches, and how AC1 is proved>

## Slice 2: <title>
- status: TODO
- mode: afk
- review: yes
- blocks:
- blocked_by: 1
- acs: AC2
- commit:

<description>

## Notes
```

`@build` edits the `- key: value` lines with `sed`, so keep their shape: slices numbered
from 1, `blocks` and `blocked_by` as space-separated slice numbers.

```bash
~/.agents/bin/fm set "$DIR/board.md" title "Board: <title>"
~/.agents/bin/fm set "$DIR/board.md" ticket "<KEY, or empty>"
~/.agents/bin/fm set "$DIR/board.md" repo "<repo folder, relative to the project's top folder>"
~/.agents/bin/board-check "$DIR/board.md"
```

`repo` is how every later skill finds the code. Leave it empty only when the project is
itself the repo. End with the path and "Next: `@build <slug>`".
