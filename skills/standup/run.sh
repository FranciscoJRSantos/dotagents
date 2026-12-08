#!/usr/bin/env bash
# Unattended @standup run for the 07:00 automation: opens a titled OpenCode session
# on the internal model, and retries once on Haiku if that run fails (NUC down).
set -u
cd "$HOME/dotme/dotagents" || exit 1

TITLE="Standup $(date +%F)"
PROMPT="Run the @standup brief for today, unattended: follow ~/.config/opencode/skills/standup/SKILL.md Steps 1-3. Read-only on Jira and GitLab; write only the brief."
FALLBACK_MODEL="${STANDUP_FALLBACK_MODEL:-claude-agent/haiku}"

opencode run --agent standup --auto --title "$TITLE" "$PROMPT" && exit 0

echo "standup: primary model failed, retrying on $FALLBACK_MODEL" >&2
opencode run --agent standup --auto -m "$FALLBACK_MODEL" --title "$TITLE (fallback: $FALLBACK_MODEL)" "$PROMPT"
