---
description: >
  Unattended runner for the monthly @reflect, used by the first-Monday 08:00 automation.
  Runs the reflect skill end to end without questions. Writes only the note; never
  applies a change.
model: llamared/qwen4-35b-a3b
mode: subagent
permissions:
  - action: external_directory
    resource: "~/Documents/projects/*"
    effect: allow
  - action: edit
    resource: "*"
    effect: deny
  - action: shell
    resource: "*"
    effect: allow
  - action: webfetch
    resource: "*"
    effect: deny
  - action: subagent
    resource: "*"
    effect: deny
---

# Reflect

Read `~/.config/opencode/skills/reflect/SKILL.md` and follow it to the end, writing the note
without waiting for confirmation.

- Write the note with a shell heredoc BECAUSE this agent has no edit permission.
- Never ask questions BECAUSE nobody is watching at 08:00; put doubts in the note.
