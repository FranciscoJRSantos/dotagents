---
name: reflect
description: >
  Monthly look at how the agent setup is doing: at most three proposals, taken from
  corrections the user had to repeat, learned rules to promote or delete, and things
  installed but unused. Proposes only. Use when the user says "reflect", "harness
  retrospective", "improve my harness", "@reflect". Entry point: @reflect [days]
---

# Reflect

Find the few changes to the setup that would save the user from repeating themselves, and
propose them in one short note. Nothing is applied: the user reads it and decides.

## Gotchas

- Never edit skills, agents, rules or config BECAUSE a setup that edits itself drifts
  without anyone noticing. The note is the only file you write.
- Never propose more than three changes BECAUSE more go unread. None is a good result.
- Never propose from the collected lines alone BECAUSE they match on wording: open the
  cited session, rule or file first, and drop what does not hold.
- Prefer deleting or shortening over adding BECAUSE every rule costs attention in every
  session.
- Never copy patient data, secrets or client code into the note.

## Step 1: Collect

```bash
SKILL_DIR="$HOME/.config/opencode/skills/reflect"
REPO=$(python3 -I "$SKILL_DIR/collect.py" --print-repo)
python3 -I "$SKILL_DIR/collect.py" --days "${DAYS:-31}"
ls "$REPO"/.agents/notes/reflect-*.md | tail -1    # the previous note
```

Read the previous note, so you do not repeat a proposal the user already passed on. Read
the lines about `reflect` in `~/.agents/todo.md` and answer them under **Asked for**.

## Step 2: Look for three things

1. **Repeated corrections.** The user telling agents the same thing in two or more
   sessions. A one-off instruction is not a correction. Check whether a rule already
   exists: if it does and is ignored, propose making it shorter or moving it, not a second
   rule.
2. **Learned rules.** One that applies in several repos belongs in that project's
   `AGENTS.md`, or in the global one. One that is outdated, contradicted or a duplicate
   should go. Read each copy
   in full before calling it a duplicate: a rule about release branches is not a copy of
   the one about commit subjects.
3. **Unused things.** Skills and MCP servers with no session in 90 days, unless they are
   kept on purpose for rare work (`assess`, `create-skill`).

Rank by how often the problem cost the user something, and keep the top three.

## Step 3: Write the note

In an interactive session, show it first. Unattended, write it directly.

```bash
NOTE="$REPO/.agents/notes/reflect-$(date +%F).md"
cat > "$NOTE" <<'EOF'
# Reflect <YYYY-MM-DD>

## 1. <what to change, in plain words>
- **Change:** <one sentence, with the file and line>
- **Evidence:** <date, project and session title, or file:line; two or more for a correction>
- **If this is wrong:** <what it would cost>

## Asked for
- <answers to the to-do lines, or drop this section>
EOF
~/.agents/bin/fm set "$NOTE" title "Reflect $(date +%F)"
```

With nothing worth proposing, the note says so in one line.

## Step 4: Report

The note's path, then one line per proposal. Apply nothing unless the user asks.
