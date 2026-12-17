#!/usr/bin/env bash
# Unattended weekly @reflect run for the Monday automation: opens a titled OpenCode
# session in the dotme coordinator project on the local llamared model. The audit
# covers every project's sessions and memory stores; the note lands in the harness
# repo under .agents/notes/. Read-only on memory and harness.
# The model is passed explicitly so an unresolvable model fails the run instead of
# silently falling back to the global default.
set -u
cd "$HOME/dotme" || exit 1

TITLE="Reflect $(date +%F)"
PROMPT="Run the @reflect weekly retrospective for today, unattended: follow ~/.config/opencode/skills/reflect/SKILL.md Steps 1-4. Read-only on memory and harness; write only .agents/notes/reflect-$(date +%F).org in the harness repo and do not apply any proposals."
opencode run --agent reflect --auto -m "${REFLECT_MODEL:-llamared/qwen4-35b-a3b}" --title "$TITLE" "$PROMPT"
