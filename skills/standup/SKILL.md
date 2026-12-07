---
name: standup
description: >
  Draft the daily standup (yesterday, today, blockers) and the list of MRs worth
  reviewing, from Jira, GitLab and the previous working day's OpenCode and Claude
  Code sessions. Use when the user says "standup", "what did I do yesterday",
  "daily update", "what can I review", "@standup". Read-only on Jira and GitLab;
  writes one Markdown brief.
  Entry point: @standup [YYYY-MM-DD]
---

# Standup Skill

Runs `collect.py` to gather the raw facts deterministically, then condenses them
into a short brief ready to paste into chat. Also runs unattended at 07:00 on
weekdays through the `standup` agent.

---

## Gotchas

- Never edit, comment on, transition or approve anything in Jira or GitLab BECAUSE
  the brief is a read-only summary and runs unattended.
- Always get facts from `collect.py` and never query Jira or GitLab yourself BECAUSE
  the script carries the tested JQL, the Monday-covers-Friday rule and the review
  filters; ad-hoc queries drift.
- Always copy the review table from `collect.py` unchanged BECAUSE it is already
  final and rewriting it invites dropped or invented rows.
- Never invent work: an item must trace to a Jira key, an MR or a session prompt
  BECAUSE the brief is read out to the team.
- Always report every `ERROR:` line in a final Notes section BECAUSE a failed source
  otherwise looks like a quiet day.
- Never quote session prompts verbatim BECAUSE they can contain pasted data; summarise
  the work in one line.
- Always ignore sessions that only ran slash commands, context dumps or the standup
  itself BECAUSE they are not work.

---

## Step 1: Collect

```bash
SKILL_DIR="${OPENCODE_SKILL_DIR:-${CLAUDE_SKILL_DIR:-$HOME/.config/opencode/skills/standup}}"
python3 -I "$SKILL_DIR/collect.py" ${DATE:+--date "$DATE"}
```

`DATE` is the optional argument; the default is today in Europe/Lisbon.

## Step 2: Condense

- **Yesterday:** merge the Jira changes, GitLab activity and sessions into one line
  per piece of work, ticket key or MR ref first. Group repeated events (several
  comments on one MR = "reviewed X"). Max ~8 lines.
- **Today:** in-progress tickets first, then my MRs with unresolved threads,
  conflicts or failed merge status, then sprint items. Max ~5 lines.
- **Blockers:** copy the `Jira: blockers` section as-is (it is already filtered to
  open blocking links, Blocked status and flags), one line each; "(none)" → "None".

## Step 3: Write

```bash
OUT="${STANDUP_DIR:-$HOME/.agents/notes/standup}"; mkdir -p "$OUT"
cat > "$OUT/<YYYY-MM-DD>.md" <<'EOF'
# Standup <YYYY-MM-DD>
## Yesterday
- ...
## Today
- ...
## Blockers
- None
## Reviews I could do
<table from collect.py>
## Notes
<ERROR lines, or omit the section>
EOF
notify-send "Standup brief ready" "<N> reviews, <B> blockers - $OUT/<YYYY-MM-DD>.md" || true
```

In an interactive session, also print the brief in chat.

## Quality Bar

- Fits on one screen; each line under ~100 characters.
- Every line traces to a Jira key, MR or session.
- A failed source is visible, never silent.
