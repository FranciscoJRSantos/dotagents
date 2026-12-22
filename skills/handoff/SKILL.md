---
name: handoff
description: >
  Continue this work in a fresh session: opens a new session with everything it needs
  in its prompt, then archives this one. Use when the user says "handoff", "continue in
  a new session", or ends a session mid-work.
  Entry point: @handoff [what the next session will focus on]
argument-hint: "What will the next session be used for?"
disable-model-invocation: true
---

# Handoff

Open the next session with a prompt that lets it continue without asking questions. The
prompt is the handoff; no file is written.

## Gotchas

- Point at files, commits, tickets and MRs instead of copying them BECAUSE copies drift.
- Never put a secret or patient data in the prompt BECAUSE sessions are stored.
- Anything a later session needs for good belongs in the board's `## Notes` or `AGENTS.md`
  BECAUSE the prompt is read once.

## Step 1: Write the prompt

Find the work folder with `~/.agents/bin/artifact-dir "<slug, ticket key, or empty>"` and
check the branch and `git status` in its `REPO`. In under 40 lines, cover:

- the goal, and the focus from the invocation;
- where things stand: branch, last commit, uncommitted changes, what is done and is not;
- what was decided or ruled out in this session and is written nowhere else;
- the next actions in order, and the skill to use;
- paths to `board.md` and `decisions.md`, the ticket and the MR.

## Step 2: Open it

Title it like this thread, starting with the ticket key when there is one:

```bash
~/.agents/bin/handoff-session --title "<KEY or thread>: <focus>" --repo "<REPO>" <<'EOF'
<the prompt>
EOF
```

- **`NEXT_SESSION: <title>`**: say "Next session `<title>` is open: switch to it and say
  go." This session is archived once the new one has answered.
- **`MANUAL: …`**: show the prompt in full. This session stays open.
