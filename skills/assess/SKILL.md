---
name: assess
description: >
  Multi-repo tech-lead assessment. Surveys every repo of a system, verifies and ranks
  the findings (Tech Debt, Areas of Improvement, Refactors, Architectural Gaps) and
  hands them to @reporting. Use when the user says "assess the system", "tech
  assessment", "tech lead review", "survey the repos", "find tech debt across repos",
  "@assess triage" or "@assess agreed".
  Entry point: @assess [system] | @assess triage | @assess agreed
disable-model-invocation: true
---

# Assess Skill

Runs a tech-lead review across all repos of one system as a single system: a manifest
of repos, a tool preflight, parallel read-only surveys, a cross-repo pass, an optional log check, then verification,
ranking and a triage file the team discusses on Confluence. Three modes share this file:
`@assess [system]` runs the assessment, `@assess triage` checks the triaged
`findings.md`, `@assess agreed` turns agreed findings into drafts. `@assess` never
posts anything; `@reporting` owns every Confluence write. Detail lives in the run
folder, not in chat.

The finding and interface-sheet shapes are defined once in `finding-schema.md`, next to
this file.

---

## Gotchas

- Never install a tool or clone a repo without the user's confirmation BECAUSE the machine and the checkouts are the user's; print the command and wait.
- Always show the system map and wait for "ok" before any survey BECAUSE a wrong manifest wastes up to 13 surveys and a wrong repo list invalidates the cross-repo pass.
- Never run more than 4 surveyors at once BECAUSE each reads a whole repo and a larger fan-out exhausts the shared quota window.
- Never let a survey, finding or report contain a raw log line, payload or data value BECAUSE the output can reach Confluence and may be PHI; code and config citations only.
- Never write to a surveyed repo BECAUSE the teams have not asked for changes; everything goes under `.agents/`.
- Always resolve the run folder with `~/.agents/bin/artifact-dir` BECAUSE triage and agreed mode must find the run that run mode created, including after `/clear`.
- Always write artifacts as Markdown with flat frontmatter (through `~/.agents/bin/fm set`) and Markdown inline code for paths and identifiers BECAUSE the run folder is read in OpenCode Desktop and the work index.
- Never write to Jira BECAUSE ticket creation is a separate, later decision; this skill only writes local drafts.

---

## Mode: run (`@assess [system]`)

### Step 1: Resolve the System and the Run Folder

`<system>` is the argument, or the name in `.agents/system.md`, or the repo directory name. The run folder is `assess-<system>-<YYYY-MM>` (slug it with `~/.agents/bin/slug`).

```bash
SYSTEM=<system>
SLUG=assess-$(~/.agents/bin/slug "$SYSTEM")-$(date -u +%Y-%m)
OUT=$(~/.agents/bin/artifact-dir "$SLUG")
echo "$OUT"
```

Before anything else, archive earlier runs of this system that were already published: for every other `assess-<system>-*` folder in `.agents/artifacts/` holding a `published.md`, apply Step 14 and tell the user which ones moved, so the latest published run stays comparable in Step 8.

- **`ARTIFACT_DIR=…`** — an earlier run of this month exists; ask "Resume it or start fresh?" and, on fresh, set `SLUG="$SLUG-2"` and re-run `artifact-dir` with it before anything else.
- **`NOT FOUND: <slug>`** — a new run. Create it:

<!-- agents-gitignore:begin — shared verbatim across every skill that writes into .agents/; make lint-agents checks identity -->
```bash
# .agents/ is agent state: ignore everything except the shared, tracked files.
mkdir -p .agents
[ -f .agents/.gitignore ] || printf '*\n!.gitignore\n!conventions.md\n!review.md\n' > .agents/.gitignore
```
<!-- agents-gitignore:end -->

```bash
DIR=.agents/artifacts/$SLUG
S=<this skill's own directory, next to this SKILL.md>   # holds the helper scripts; reused in every step below
mkdir -p "$DIR/surveys"
```

### Step 2: Load or Draft the System Map

`.agents/system.md` is the manifest of repos and persists across runs. If it exists, show it and skip to the confirmation.

If it is missing, draft it. Sources, in this order, each read-only:

```bash
# Terraform: services, queues, buckets, databases the system declares
grep -rhE '^(resource|module) "' --include='*.tf' . 2>/dev/null | sort -u | head -80
# AWS (optional): what is actually deployed
aws ecs list-services --cluster <cluster> --output text 2>/dev/null | head -40
# glab (cross-check): project names under the group
glab repo list --group <group> 2>/dev/null | head -40
# Local checkouts next to this repo
ls -d ../*/.git 2>/dev/null
```

Classify every repo as: **cloned** (a checkout exists), **deployed, not cloned** (list it with `git clone <url> <path>`; do not run the command), or **cloned, not deployed** (flag it as a possible orphan). Draft the manifest:

```bash
cat > .agents/system.md <<'EOF'
# System: <system>

| Repo | Path | Role | Status |
|------|------|------|--------|
| <repo> | <relative path> | <one phrase: api, worker, ml-training, infra, ...> | cloned / not cloned / orphan? |

## Not cloned
- <repo>: git clone <url> <path>
EOF
```

**Confirmation gate.** Show the table and ask: "System map for `<system>` — ok to survey the cloned repos, or edit it first?" Write the file only after the user confirms, and survey nothing until they say "ok".

### Step 3: Tool Preflight

Check the tools the run needs and write `preflight.md`. Never install anything: print the command and wait.

```bash
DIR=.agents/artifacts/$SLUG
check() { command -v "$1" >/dev/null 2>&1 && echo "- OK \`$1\`" || echo "- MISSING \`$1\` :: $2"; }
{
  printf '# Preflight\n\n## Tools\n'
  check git "dnf install git"
  check python3 "dnf install python3"
  check yq "dnf install yq"
  check pandoc "dnf install pandoc"
  check glab "dnf install glab"
  check terraform "see https://developer.hashicorp.com/terraform/install"
  check aws "dnf install awscli2"
} > "$DIR/preflight.md"
~/.agents/bin/fm set "$DIR/preflight.md" title "Preflight"
~/.agents/bin/fm set "$DIR/preflight.md" created "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cat "$DIR/preflight.md"
```

If anything is `MISSING`, show the install commands and ask: "Reply `installed` to re-check, or `skip` to continue without." On `installed`, re-run the block; on `skip`, append `## Skipped` with the tool names to `preflight.md`. Missing `terraform`, `aws` or `glab` only narrows the cross-repo pass; say so.

### Step 4: Survey the Repos

For every cloned repo in the confirmed map, start one `assess-surveyor` subagent with its repo path, repo name, output path `$DIR/surveys/<repo>.md`, the absolute path of `hotspots.py` (in this skill's own directory, next to this `SKILL.md`) and the repo's line from the system map. Run **at most 4 at a time**: start 4, start the next as each returns.

Each surveyor reads the hotspots first (`python3 -I hotspots.py <repo> 6` — commits and authors per file over 6 months), writes `surveys/<repo>.md` with findings and an interface sheet, and returns a short summary plus a `GATE:` line. A `GATE: BLOCKED` repo is listed as a coverage gap in the run summary, not retried silently.

Update `.agents/STATE.md` with `position` set to `assess — surveyed <n>/<total> repos` (via `~/.agents/bin/fm set`), then continue to Step 5.

### Step 5: Cross-Repo Static Pass

Match what every repo consumes against what the others (or Terraform, or an OpenAPI spec) declare, in both directions. Collect the Terraform files of the system and, when a repo ships an OpenAPI spec, its route keys (the spec wins for HTTP routes):

```bash
# OpenAPI route keys, one "METHOD /path" per line (only when a spec exists)
yq '.paths | to_entries | .[] | .key as $p | .value | keys | .[] | select(test("^(get|post|put|patch|delete|head|options)$")) | upcase + " " + $p' <openapi.yaml> > "$DIR/openapi-keys.txt"
python3 -I "$S/interface_match.py" "$DIR" --tf <infra/main.tf> [--tf <more.tf>] [--openapi "$DIR/openapi-keys.txt"] > "$DIR/interface-match.json"
```

Write `cross-repo.md` from the match plus four fixed checks, in this skeleton:

```bash
cat > "$DIR/cross-repo.md" <<'EOF'
# Cross-repo pass

<the Interface match section from interface_match.render(), or the JSON summarised the same way>

## Fixed checks
### API contracts
- <unmatched HTTP consumers and producers, versioning gaps, each with `repo` and `path:line`>
### Data contracts
- <queue, topic, bucket and table shapes read in one repo and written in another, each cited>
### Config and infra drift
- <env vars and resources one repo needs that Terraform or the other repos never declare>
### Shared dependencies and practices
- <same library at different majors, three styles of the same thing, a missing shared standard>
EOF
~/.agents/bin/fm set "$DIR/cross-repo.md" title "Cross-repo pass"
~/.agents/bin/fm set "$DIR/cross-repo.md" created "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
```

You verify each unmatched item yourself before writing it: open the two cited lines and drop the entry if the match failed only on naming (a renamed route, a runtime-built queue name). Anything you cannot confirm goes under `## Open questions` in the same file, never as a fact. A repo with no interface sheet (a `GATE: BLOCKED` survey) is a coverage gap; name it. If `terraform` was skipped in the preflight, say the match ran without infrastructure declarations.

Then turn every confirmed unmatched item into a finding record (shape in `finding-schema.md`) in `$DIR/surveys/system.md` under `## Findings`, with `- repo: system`, `- id: system-<NN>`, `- path:` set to `<repo>/<path>` and the evidence cited as "`<repo>/<path>:<line>`", so verification and ranking pick it up. `cross-repo.md` stays the readable record; only findings in `surveys/` reach `findings.md`.


### Step 6: Log Check (optional, production access only)

The log check reads production telemetry, so it is opt-in and runs only when the environment has AWS access.

```bash
aws sts get-caller-identity >/dev/null 2>&1 || echo NO_AWS_ACCESS
```

- **No AWS access** — skip the step. Write `## Coverage gaps` into `$DIR/log-check.md` with the line "Log check skipped: no AWS access" and continue.
- **Otherwise** — confirmation gate. Name the log groups, queues and the 14-day window from the system map and ask: "Run the log check against these (read-only, totals only)?" Run nothing until the user confirms.

On confirmation, run the templates in `log-queries.md` (next to this `SKILL.md`) for each repo that has a log group or queue in the map, and write `log-check.md`:

```bash
cat > "$DIR/log-check.md" <<'EOF'
# Log check

## Totals
### <repo>
- `<verb> <route>` <caller> <status> :: <count>
- `<queue>` sent <n>, received <n>, oldest message <hours> h

## Coverage gaps
- <batch window, service without access logs, short retention, failed query: one line each, with the repo>
EOF
~/.agents/bin/fm set "$DIR/log-check.md" title "Log check"
~/.agents/bin/fm set "$DIR/log-check.md" created "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
~/.agents/bin/fm set "$DIR/log-check.md" window "14 days"
```

Totals only, IDs masked: the templates capture routes and caller families, never a path ID, address or message. If any value in a result looks like a record identifier or a raw line, drop it and add a coverage gap instead of writing it. Batch windows shorter than the 14 days and services with no access logs are coverage gaps, never evidence that nothing happened. Turn a total that supports a finding (an unused route, a growing backlog) into a finding record in `$DIR/surveys/system.md` (create it as in Step 5 if absent), with the evidence cited as "`log-check.md:<line>`", always phrased as "no traffic in the window". Only findings under `surveys/` reach Step 7 and `findings.md`.

### Step 7: Verify the Findings

Give the verifier the claims only, never the survey files. `claims` prints `{id, repo, claim, evidence}` and nothing else (no confidence, no reasoning):

```bash
ls "$DIR"/surveys/*.md >/dev/null || { echo "no surveys"; exit 1; }
python3 -I "$S/findings_md.py" claims "$DIR"/surveys/*.md > "$DIR/claims.json"
```

Start one `assess-verifier` subagent with the contents of `claims.json`, each repo's path (from the system map; for `system` findings the evidence starts with `<repo>/`, and `log-check.md:<line>` is read in the run folder) and the output path `$DIR/verification.md`. The verifier runs on a different model family from the surveyor and writes one heading per finding ID with `- confidence:` and `- verdict:`. A finding with no heading counts as dropped.

Buckets, applied by `findings_md.py build` in Step 9: confidence ≥80 is kept, 50–79 goes to Open questions, below 50 or with no `path:line` citation is dropped (the verifier's heading is the log), and `intentional` code goes to "Looks bad but is fine". A `GATE: BLOCKED` verifier is reported to the user; do not rank unverified findings.

### Step 8: Compare with the Earlier Run

Find the latest earlier run of this system, in `.agents/artifacts/` or `.agents/archive/`:

```bash
PREV=$(python3 -I "$S/compare_runs.py" previous "$DIR") || PREV=
echo "${PREV:-first run}"
```

No earlier run (`none`) means this is the first run: leave `PREV` empty and carry on. Otherwise Step 9 passes it to `build`. Findings match on `repo + path + kind + rule` (the title when the rule is `other`), never on line numbers, and are tagged NEW, RESOLVED, PERSISTING or WORSENED (priority went up). A finding the team rejected last time stays out unless its cited file changed in git since that run, so settled non-issues do not come back every month.

### Step 9: Rank and Write findings.md

Pass `--prev "$PREV"` when Step 8 found an earlier run. One command parses the surveys, applies `verification.md`, ranks and writes `findings.md`. Pass each cloned repo as `name=path` so `owner` is pre-filled from git history:

```bash
python3 -I "$S/findings_md.py" build "$DIR" [--prev "$PREV"] <repo>=<path> <repo>=<path> ...
```

Ranking is `priority = impact × interest ÷ effort`, with security, PHI and data-correctness findings first. Groups: Quick wins (impact ≥3, effort ≤2), Strategic (impact ≥3, effort ≥3), Track (impact <3 or beyond the 15-per-repo cap), Accepted (accepted risk). Each ranked finding gets `- group:` and the system Top 5 gets `- top5: yes`. Every finding starts with `- triage: NEW`. With `--prev`, each finding also gets `- change:` (`NEW`, `PERSISTING`, `WORSENED`), findings the team rejected earlier are dropped unless their cited file changed since, and `changes.md` lists the counts plus `RESOLVED` findings and agreed-but-not-done ones. Print the counts `build` returns and list any `malformed` findings it skipped (a bad `impact`, a missing `path`) as coverage gaps; if `nothing_material` is true, say "nothing material found" rather than padding the list.

Tell the user to open `findings.md` (OpenCode Desktop or their editor), set each finding's `- triage:` line to `ACCEPTED`, `REJECTED` (with a `- reason:`) or `EDITED`, then run `@assess triage`.

### Step 10: Hand Off to `@reporting`

Run mode ends at `findings.md`: the report needs the team's triage first. Once `@assess triage` passes (Step 11), build and publish the report with `@reporting assessment <slug>` (the run folder's slug); it reads `findings.md`, `.agents/system.md`, `cross-repo.md`, `log-check.md` and `verification.md` from the run folder and owns the preview, the PHI scan and the Confluence write. Never post anything from here. Update `.agents/STATE.md` with `position` set to `assess — findings.md written, awaiting triage` (via `~/.agents/bin/fm set`) and tell the user the next two commands: triage in `findings.md`, then `@assess triage`.

---

## Mode: triage (`@assess triage`)

### Step 11: Check the Triage

Resolve the run folder (an explicit slug, or the only active `assess-*` folder), then check `findings.md`:

```bash
OUT=$(~/.agents/bin/artifact-dir "$SLUG"); rc=$?
DIR=$(printf '%s\n' "$OUT" | sed -n 's/^ARTIFACT_DIR=//p')
S=<this skill's own directory, next to this SKILL.md>
python3 -I "$S/findings_md.py" check "$DIR/findings.md"
```

Exit 1 lists every finding still `NEW` and every `REJECTED` finding without a `reason`; show the list and stop. Exit 0 prints the triage counts (for example `{"ACCEPTED": 9, "EDITED": 2, "REJECTED": 3}`); show them and recommend `@reporting` to build the report. `AMBIGUOUS` or `NOT FOUND` from `artifact-dir`: show it and ask for the slug.

---

## Mode: agreed (`@assess agreed`)

### Step 12: Mark the Agreed Findings

Run this in a new session, after the team and the PO have discussed the published page. Resolve the run folder by its slug (a run archived after publishing is moved back by `artifact-dir`, reported as `REOPENED`):

```bash
OUT=$(~/.agents/bin/artifact-dir "$SLUG"); rc=$?
echo "$OUT"
DIR=$(printf '%s\n' "$OUT" | sed -n 's/^ARTIFACT_DIR=//p')
S=<this skill's own directory, next to this SKILL.md>
cat "$DIR/published.md"
```

Read the discussion: fetch the page named in `published.md` with `getConfluenceContent` (`detail: "full"`), and its footer and inline comments (find the operations with `discover`, query "get confluence page comments"; read-only). Match each comment to a finding ID in the page and summarise per finding in two lines: who said what, and whether it reads as agree, object or change. Also read `findings.md`.

Show the summary, then ask the user: "Which finding IDs did the meeting agree on? Add a note after `=` if you want one (for example `api-03=do first`)." The agreed set is the user's decision, never inferred from the comments. Confirm before writing: "Mark these N as AGREED?" Then:

```bash
python3 -I "$S/findings_md.py" agree "$DIR/findings.md" <ID>[=<note>] <ID>[=<note>] ...
python3 -I "$S/findings_md.py" check "$DIR/findings.md"
```

`agree` only moves `ACCEPTED` and `EDITED` findings; it fails on an unknown or rejected ID, so show the error and ask again. Nothing is written to Confluence or Jira.

### Step 13: Write Drafts

For the AGREED findings only, write local drafts. Read them as JSON (`python3 -I "$S/findings_md.py" parse "$DIR/findings.md"`, keep `triage` AGREED), then split on `group`: `quick-wins` become tickets, `strategic` become `@spec` seeds; agreed `track` findings stay in `findings.md` with their note. Drafts are Markdown because they are pasted into Jira or fed to `@spec`.

```bash
mkdir -p "$DIR/drafts/spec-seeds"
cat > "$DIR/drafts/tickets.md" <<'EOF'
# Draft tickets: <system> (<YYYY-MM>)

Copy these into Jira by hand; nothing here has been created.

## <finding id>: <title>
- Repo: <repo>
- Owner: <owner>
- Summary: <proposal, one sentence>
- Why: <claim>
- Evidence: <path:line>
- Acceptance: <what proves it is fixed, one line>
- Note: <the agreed note, or "none">
EOF
cat > "$DIR/drafts/spec-seeds/<finding id>.md" <<'EOF'
# @spec seed: <title>

Run `@spec <topic>` with this as the starting point.

- Topic: <title>
- Repo: <repo>
- Problem: <claim>
- Evidence: <path:line>
- Direction proposed: <proposal>
- Agreed note: <the note, or "none">
- Open question for the grill: <the decision the team has not made yet>
EOF
```

Write one section per quick win in `tickets.md` and one file per strategic finding in `spec-seeds/`. Never call Jira; a later `@assess tickets` mode is out of scope for this version. Tell the user the two paths.

### Step 14: Archive the Run

A published run leaves the active folder. When `$DIR/published.md` exists, move the folder to the archive; `artifact-dir` brings it back (`REOPENED`) if a later `@assess agreed` or `@reporting` names it:

```bash
DEST=".agents/archive/$(basename "$DIR")"
if [ -f "$DIR/published.md" ]; then
  mkdir -p .agents/archive
  if [ -e "$DEST" ]; then
    echo "archive entry $DEST already exists: not moving; ask the user which to keep"
  else
    mv "$DIR" "$DEST" && echo "archived $(basename "$DIR")"
  fi
fi
```

Run it at the end of agreed mode, and at the start of a new run (Step 1) for every other `assess-<system>-*` folder in `.agents/artifacts/` that holds a `published.md`. Update `.agents/STATE.md` with `position` set to `assess — <slug> archived` (via `~/.agents/bin/fm set`). A run with no `published.md` stays where it is: it has not reached the team yet.

---

## Quality Bar

A good assessment should:
- Cover every cloned repo or list the repos it could not cover, with the reason
- Cite `path:line` for every finding and interface-sheet entry
- Stay read-only against the surveyed repos and contain no raw data from logs or payloads
- Leave every decision to the team: findings are proposals, never silently dropped without a log entry
