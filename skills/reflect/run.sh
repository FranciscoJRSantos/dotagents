#!/usr/bin/env bash
# Unattended weekly @reflect run for the Monday automation: opens a titled OpenCode
# session on the local llamared model. Read-only on memory and harness; writes only
# the note under .agents/notes/.
set -u
cd "$HOME/dotme/dotagents" || exit 1

TITLE="Reflect $(date +%F)"
PROMPT="Run the @reflect weekly retrospective for today, unattended: follow ~/.config/opencode/skills/reflect/SKILL.md Steps 1-4. Read-only on memory and harness; write only .agents/notes/reflect-$(date +%F).org and do not apply any proposals."
opencode run --agent reflect --auto --title "$TITLE" "$PROMPT"
