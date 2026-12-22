#!/usr/bin/env bash
# Unattended monthly @reflect run. The automation fires every Monday at 08:00; cron cannot
# say "first Monday", so any other Monday exits here. REFLECT_FORCE=1 runs it now.
# The model is passed explicitly so an unresolvable model fails the run instead of
# silently falling back to the global default.
set -u
if [ "$(date +%-d)" -gt 7 ] && [ -z "${REFLECT_FORCE:-}" ]; then
  echo "Not the first Monday of the month: skipped"
  exit 0
fi
cd "$HOME/dotme" || exit 1

PROMPT="Run the monthly @reflect for today, unattended: follow ~/.config/opencode/skills/reflect/SKILL.md. Write only the note and apply nothing."
opencode run --agent reflect --auto -m "${REFLECT_MODEL:-llamared/qwen4-35b-a3b}" --title "Reflect $(date +%F)" "$PROMPT"
