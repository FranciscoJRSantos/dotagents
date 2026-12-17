#!/usr/bin/env bash
# Unattended @standup run for the 07:00 automation: opens a titled OpenCode session
# in the AIH coordinator project on the internal model, and retries once on Haiku if
# that run fails (NUC down).
# The model is passed explicitly so an unresolvable model fails the run instead of
# silently falling back to the global default, which is not company-safe.
set -u
cd "${STANDUP_CWD:-$HOME/Documents/projects/AIH}" || exit 1

TITLE="Standup $(date +%F)"
PROMPT="Run the @standup brief for today, unattended: follow ~/.config/opencode/skills/standup/SKILL.md Steps 1-3. Read-only on Jira and GitLab; write only the brief."
PRIMARY_MODEL="${STANDUP_MODEL:-llamared/qwen4-35b-a3b}"
FALLBACK_MODEL="${STANDUP_FALLBACK_MODEL:-claude-agent/haiku}"

opencode run --agent standup --auto -m "$PRIMARY_MODEL" --title "$TITLE" "$PROMPT" && exit 0

echo "standup: primary model failed, retrying on $FALLBACK_MODEL" >&2
opencode run --agent standup --auto -m "$FALLBACK_MODEL" --title "$TITLE (fallback: $FALLBACK_MODEL)" "$PROMPT"
