---
name: spec
description: >
  Interview the user about a plan or design until every open decision is resolved,
  then write the decision log that @arch plans from. For the Full lane: work that
  spans repos, changes a data or API contract, touches a production model or patient
  data, or has a decision still open. Entry point: @spec [topic | TICKET-KEY]
---

# Spec

Resolve every open decision, one at a time, and write them down once the user agrees.
Read the code and the ticket before asking: never ask what they can answer.

## Step 1: Context

Start from the topic or ticket in the invocation; ask for one only when there is none.
Read the ticket, linked docs and the code involved. When the work turns out to have no
open decision and none of the Full conditions above, say so and suggest `@build` instead.

Name this session, keeping the key or topic its thread already uses:
`~/.agents/bin/thread name "<KEY or topic>: spec"`.

## Step 2: Decision tree

List the decisions in dependency order, one line each, with what each one blocks. Ask
whether anything is missing, then wait.

## Step 3: Walk it

For each decision, in order:

1. Explore first. If the code settles it, say what you found and move on.
2. Ask one question, with your recommendation, the reason, and the cost of being wrong.
3. Push back on "we'll see later". If the user cannot decide yet, record it as open and
   name the decisions it blocks.

An answer that opens a new branch joins the tree.

## Step 4: Write the log

Show the resolved decisions in a few lines and wait for approval. Then create the folder,
named after the ticket or topic (on `EXISTS`, ask whether to continue that work or pick
another name):

```bash
~/.agents/bin/artifact-dir --new "$(~/.agents/bin/slug "<KEY and summary, or topic>")"
```

Write `decisions.md` there:

```markdown
# Decisions: <topic>

## Context
<what is being decided, and why now>

## Decisions

### D1: <question>
- **Answer**: <answer>
- **Why**: <reason, and the alternative that lost>

## Open
- <unresolved decision and what it blocks, or "None">
```

```bash
~/.agents/bin/fm set "$DIR/decisions.md" title "Decisions: <topic>"
~/.agents/bin/fm set "$DIR/decisions.md" ticket "<KEY, or empty>"
```

End with the path and "Next: `@arch <slug>`". Write nothing to Jira: `@ship` carries the
decisions into the MR, where they outlive this folder.
