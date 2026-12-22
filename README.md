# dotagents

Research-backed agent skills and subagents for software engineering workflows.
Skills run inside OpenCode and are invoked with `@<skill-id>`.

See [AGENTS.md](AGENTS.md) for the architecture, the artifact chain and the
`.agents/` conventions. That file is the home for the artifact-chain table; this
README covers setup and the catalogue.

## Workflows

| Lane | For | Steps |
|---|---|---|
| Ask | questions, nothing merged | a plain prompt |
| Quick | code, the default | `@build` → `@review` → `@ship` |
| Full | several repos, a data or API contract, a production model, patient data, an open decision | `@spec` → `@arch` → `@build` → `@review` → `@ship` |

The branch gets one review, which you do together with the agent: it walks you through the
places that matter, then shows its findings. Work is kept in Markdown files under
`.agents/artifacts/<slug>/` (see [AGENTS.md](AGENTS.md)).

---

## Setup

```bash
git clone <repo>
make link   # stow skills, agents, plugins, bin/ and harness config into OpenCode and ~/.agents
```

`make link` regenerates the `stow/` packages (relative symlinks into the repo
sources) and runs `stow --no-folding -R`. Nothing is copied: edits to a skill, agent, plugin
or script take effect in place, so there is no deploy step and no drift. Only the
entries stow owns are touched; anything else at the destination (e.g.
plugin skills, hand-made agents) is left alone.
Preview with `make link DRY_RUN=1`. An unmanaged real file that collides with a stowed name makes stow stop with a conflict; move it aside and re-run. New or deleted skills and agents need a new
`make link`; the first run also retires the old `.personal-agents-manifest` copies.

Skills are invoked with `@<id>` and need no command file.

---

## Skills

Skills are invoked with `@<id>` (explicit) or matched by description (ambient).

| Skill           | Invocation                            | Purpose                                                                   |
|-----------------|---------------------------------------|---------------------------------------------------------------------------|
| `@spec`         | `@spec [topic \| TICKET]`             | Resolve every open decision, one at a time, into `decisions.md`           |
| `@arch`         | `@arch <slug \| TICKET>`              | Approach, criteria and slices in `board.md`, for one repo and one MR      |
| `@build`        | `@build [slug \| TICKET \| goal]`     | One commit per slice through `slice-builder` children; takes small changes directly |
| `@review`       | `@review [slug \| !MR]`               | Walk through the places that matter, then findings, then ship or post     |
| `@ship`         | `@ship [slug]`                        | Checks, review still current, tidy commits, push, MR; archives after the merge |
| `@create-skill` | `@create-skill [skill\|agent] [name]` | Guide creation of new skills and agents using six principles as a checklist |
| `@handoff`      | `@handoff [focus]`                    | Open the next session with everything in its prompt, archive this one     |
| `@log-hours`    | `@log-hours [YYYY-MM-DD \| yesterday]` | Draft a day's Toggl entries from history + sessions; write on approval    |
| `@assess`       | `@assess [system] \| triage \| agreed`  | Multi-repo tech-lead assessment: survey, verify, rank, triage             |
| `@reporting`    | `@reporting <assessment\|status\|decision\|architecture>` | Build a structured report; publish to Confluence after preview + PHI scan + confirm |
| `@standup`      | `@standup [YYYY-MM-DD]`               | Standup brief + review queue from Jira, GitLab and sessions (read-only)   |
| `@reflect`      | `@reflect [days]`                     | Monthly: at most three proposals from repeated corrections, learned rules and unused tools |

---

## Agents

Primary agents are Tab-switchable during a session. Subagents run in isolated context windows and return findings only.

| Agent                 | Trigger                                         | Purpose                                                     | Mode     |
|-----------------------|-------------------------------------------------|-------------------------------------------------------------|----------|
| `reviewer`            | `@review`, "check my changes", "review !123"    | Code review (own branch or incoming MR). Auto-detects mode. | subagent |
| `slice-builder`       | `@build`                                        | Implements one slice or the agreed fixes; commits when told | subagent |
| `assess-surveyor`     | `@assess`                                       | Read-only single-repo survey; writes `surveys/<repo>.md`    | subagent |
| `assess-verifier`     | `@assess`                                       | Blind claim check; writes `verification.md` with confidence | subagent |
| `standup`             | 07:00 weekday `opencode run` session            | Unattended `@standup` on `llamared/qwen4-35b-a3b`           | subagent |
| `reflect`             | 08:00 first Monday, `opencode run`               | Unattended `@reflect` on `llamared/qwen4-35b-a3b`          | subagent |

---

## External Tools

Skills call these CLI tools when available. Install them separately.

| Tool                 | Used by                        | Purpose                               |
|----------------------|--------------------------------|---------------------------------------|
| `glab`               | `@ship`, `reviewer`, `@standup` | GitLab CLI for MRs and pipelines      |
| `acli`               | `@arch`, `@standup`            | Atlassian CLI for Jira                |
| `uv` / `poetry`      | `@ship`                        | Python dependency sync                |

---

## Common Patterns

**Before implementing — validate the plan:**
```
@arch TICKET
@build
```

**Before shipping — validate the pipeline:**
```
@review
@ship
```

**Context hygiene between major steps:**
```
@arch TICKET   → /clear → @build        # fresh context for implementation
@build         → /clear → @review       # fresh context for review
@review        → /clear → @ship         # fresh context for ship
```

---

## Global Rules

Your personal global rules (identity, stack, style, model routing) live at
`global/AGENTS.md`, which is **gitignored** so those details stay off this
public repo.

```bash
cp global/AGENTS.md.example global/AGENTS.md   # redacted template → local real file
$EDITOR global/AGENTS.md                        # fill in your details
make link                                       # link → ~/.config/opencode/AGENTS.md
```

`make link` symlinks `~/.config/opencode/AGENTS.md` to `global/AGENTS.md`, so
OpenCode picks it up and edits apply without a second step.

---

## Make Targets

| Command             | What it does                                                                                   |
|---------------------|------------------------------------------------------------------------------------------------|
| `make link`         | Regenerate `stow/`, stow skills + agents + plugins + bin + config + global rules |
| `make link DRY_RUN=1` | Preview the migration and stow commands (`stow/` is still regenerated)                                   |
| `make lint-links`   | Fail when a link under `stow/` does not resolve                                                |
| `make lint`         | Validate skills, agents, docs and links, then run the tests                                    |

---

## Adding a Skill

1. Create `skills/<name>/SKILL.md` with YAML frontmatter (`name`, `description`) and instructions
2. Run `make lint-skills` to validate
3. Run `make link` (new skills are not live until then)

## Adding a New Agent

1. Create `agents/<name>.md` with YAML frontmatter (`description`, `model`, `permissions`) — the agent name comes from the filename
2. Run `make lint-agents` to validate
3. Run `make link`
