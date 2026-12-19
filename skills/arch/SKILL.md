---
name: arch
description: >
  Generates a type-aware implementation plan with Kanban/DAG vertical slices and
  presents it for approval before writing artifacts. Sources the plan from a Jira
  ticket (@arch PROJ-123) or from a local @spec decision log (@arch <slug>,
  or @arch with no argument to pick from a list). Produces both plan.md and
  board.md in the work folder.
  Entry point: @arch PROJ-123 | @arch <slug>
---

# Arch Skill

Produces a structured, type-aware implementation plan with a Kanban board of
vertical slices, sourced either from a Jira ticket or from a local `@spec`
decision log. Nothing is written to Jira until the user explicitly approves.

**All slices default to `mode: afk`** — autonomous execution with no per-slice
human gates. The agent runs end-to-end, only stopping when risk classification
requires human review (at `@review`).

---

## Conversation Density

**Conversation is routing only.** Keep conversation output to 1-3 lines per decision.
Write all detail to artifacts. The user reads conversation for decisions, drills into
artifacts for detail.

- Plan text → artifact
- Kanban board → artifact
- Conversation: "Plan written to `<path>`. N slices, M dependencies. Review or say 'approved'."

---

## Gotchas

- `acli jira get` often returns sparse output for tickets with custom fields — fall back to `acli jira workitem view --json` immediately if key fields (description, type) are missing.
- Ticket type detection can fail for hybrid tickets (e.g. a Feature with ML evaluation components). When in doubt, ask the user rather than guessing — getting the type wrong produces a structurally mismatched plan.
- Never invent metric values, thresholds, or acceptance criteria — if the ticket doesn't specify them, mark them as `TBD` and flag this to the user before proceeding.
- `acli jira workitem comment create` accepts `--body-file` for ADF JSON. Always convert markdown plans to ADF before posting (Step 5 handles this).
- Never settle a design decision the ticket or decision log leaves open BECAUSE a plan built on an invented decision is worse than no plan. Name the open decision and suggest `@spec <slug>` to resolve it first.
- Always number acceptance criteria `AC1..n` and give every slice the `- acs:` list it delivers BECAUSE `@build` re-reads them before each test and review, and `board-check` fails a board slice without `- acs:` when `plan.md` numbers its criteria.

---

## Step 1: Determine the Source

`@arch` takes one of three inputs:

| Invocation | Source | Folder | Jira access |
|---|---|---|---|
| `@arch <slug>` | `<slug>/decisions.md` | `<slug>` | none |
| `@arch PROJ-123` | the Jira ticket, plus any log with `ticket: PROJ-123` in its frontmatter | that log's folder, else `proj-123-<summary>` | fetch + post |
| `@arch EPIC-12` (an Epic) | the epic and its children — [Epic Mode](#epic-mode-company) | `epic-12-<summary>` | fetch; create tickets after approval |
| `@arch` | pick from folders with `decisions.md` and no `plan.md` | the picked one | none |

`~/.agents/bin/artifact-dir <slug>` resolves a folder: it prints
`ARTIFACT_DIR=<path>`, moves an archived folder back (`REOPENED: <slug>`), and
exits 1 with `NOT FOUND: <slug>` on a typo. Do not run it under `set -e`.

### 1a. Slug

```bash
OUT=$(~/.agents/bin/artifact-dir "<slug>"); rc=$?
echo "$OUT"
DIR=$(printf '%s\n' "$OUT" | sed -n 's/^ARTIFACT_DIR=//p')
```

On `rc != 0`, show the output and ask for the right slug. Otherwise read the log:

```bash
cat "$DIR/decisions.md"
```

Build the plan from its Resolved Decisions and read `TICKET` and `PARENT` from
its frontmatter (empty when absent). Do not fetch or post to Jira.

```bash
TICKET=$(~/.agents/bin/fm get "$DIR/decisions.md" ticket 2>/dev/null || true)
PARENT=$(~/.agents/bin/fm get "$DIR/decisions.md" parent 2>/dev/null || true)
```

### 1b. Jira key

Find the work folders that name this ticket — by the `ticket:` field in any of
their Markdown frontmatter, never by folder name, the same scope `artifact-dir`
uses — active work first, then archived:

```bash
KEY=PROJ-123
TICKET=$KEY
for root in .agents/artifacts .agents/archive; do
  M=$(grep -lE "^ticket:[[:space:]]*\"?$KEY\"?[[:space:]]*$" "$root"/*/*.md 2>/dev/null |
      xargs -r -n1 dirname | xargs -r -n1 basename | sort -u)
  [ -n "$M" ] && { echo "$M"; break; }
done
```

- **One folder** — pass it to `artifact-dir` as in 1a (this reopens an archived
  one) and read its `decisions.md`, if any, to incorporate the resolved decisions.
  If it already has a `plan.md`, ask before replacing it.
- **Several folders** — list them and ask which one this plan belongs to.
- **None** — name the folder after the ticket once its summary is known (below),
  and never write into a folder that already exists under that name:

  ```bash
  SLUG=$(~/.agents/bin/slug "$KEY <summary>")
  DIR=".agents/artifacts/$SLUG"
  for d in "$DIR" ".agents/archive/$SLUG"; do
    [ -e "$d" ] && echo "EXISTS: $d"
  done
  ```

  On `EXISTS`, show the path and ask the user for the folder name to use.

Fetch the ticket from Jira:

```bash
acli jira get PROJ-123
```

If output is sparse, try:

```bash
acli jira workitem view PROJ-123 --json
```

Extract:
- Summary / title
- Description (full text, including any structured fields)
- Issue type
- Acceptance criteria (explicit or implied)
- Any linked tickets or context

**A Jira key means company work.** If the issue type is Epic, go to
[Epic Mode](#epic-mode-company). Otherwise planning the ticket is mechanical — the
team already reviewed the epic and the user approved the ticket drafts:

- Plan with no approval prompt (Step 7 is skipped), and keep the ticket's numbered
  `AC1:` criteria verbatim as the plan's Acceptance Criteria.
- When the ticket is ambiguous, leaves a design decision open (suggest `@spec`), has
  unnumbered or `TBD` criteria, or contradicts the code you read in Step 4, stop and ask
  instead of guessing.
- Post the plan summary as a Jira comment (8b) and write `board.md` (8d) with
  `ticket: <KEY>` and `parent:` in its frontmatter — the company marker `@build`,
  `@review` and `@ship` read — and the ticket's criteria copied under a
  `## Acceptance Criteria` heading as `- AC1: …` lines, so `@build` and the reviewer
  read them locally. Write no `plan.md` (skip 8c): Jira holds the ticket and the plan
  comment, and a local copy would drift.

### 1c. No argument

List the folders with a `decisions.md` and no `plan.md` yet — those are the
unplanned specs:

```bash
for d in .agents/artifacts/*/; do
  [ -f "$d/decisions.md" ] && [ ! -f "$d/plan.md" ] && basename "$d"
done
```

If there are none, ask for a Jira key and continue with 1b.

---

## Epic Mode (company)

`@arch <EPIC-KEY>` turns a team-reviewed epic into tickets `@build` can queue. The
user's review of the ticket drafts is the gate; nothing reaches Jira before it.

1. **Read** the epic, its existing children and any linked spec:

   ```bash
   acli jira workitem view EPIC-12 --json
   acli jira workitem search --jql 'parent = EPIC-12' --paginate --json
   ```

   If the epic is a catch-all with no end condition, offer the Epic Breakdown Plan
   (Step 3) instead and stop here.

2. **Draft** `tickets.md` in the epic's folder (`DIR=.agents/artifacts/$(~/.agents/bin/slug "EPIC-12 <summary>")`,
   after the `.agents/.gitignore` block in 8a). One section per ticket, each small
   enough for one MR, with numbered criteria and its dependencies:

   ```markdown
   ## T1: <summary>
   Type: Story
   Blocks: T3
   Description: <what and why, in the team's words>
   Acceptance criteria:
   - AC1: <testable condition>
   - AC2: <testable condition>
   Out of scope: <what this ticket does not cover>
   ```

   Lead the file with the epic's out-of-scope list and a one-line table of the
   tickets and their `Blocks` order, so the user reviews criteria, scope and slicing
   first. Never invent criteria the epic does not support; list open questions at the
   top instead.

   **Re-runs never duplicate.** When `tickets.md` already exists, edit it instead of
   redrafting: keep sections that carry a key (`## T1: … (PROJ-130)`) as created, and
   drop any new draft whose summary matches an existing child from step 1.

3. **Approve** with the `question` tool: "Create these <N> tickets under EPIC-12?" —
   *Create*, *Edit* (the user edits `tickets.md`, then ask again), *Cancel*. Only an
   explicit *Create* goes on.

4. **Create** each ticket without a key as a child of the epic, then the "blocks"
   links. Before creating, re-read `tickets.md` and list the epic's children again;
   skip any ticket whose summary is already a child (a crash may have created it before
   its key was written). The body — description, `AC1:` list, out of scope — is
   converted to ADF with this skill's `md_to_adf.py` (see 8b for `SKILL_DIR`):

   ```bash
   timeout 10 python3 "$SKILL_DIR/md_to_adf.py" "$BODY_MD" "$BODY_JSON"
   acli jira workitem create --project <PROJ> --type Story --parent EPIC-12 \
     --summary "<summary>" --description-file "$BODY_JSON" --json
   # T1 blocks T3:
   acli jira workitem link create --out <T1 key> --in <T3 key> --type Blocks --yes
   ```

   Write each new key into its heading (`## T1: <summary> (PROJ-130)`) right after its
   create returns, and show the keys. `@build EPIC-12` then runs them as a queue.

---

## Step 2: Detect Ticket Type

Determine the type from the ticket content. In decision log mode there is no Jira issue
type — infer the plan structure from the decision log's scope, or ask the user
which structure (ML experiment, API QoL, CI/CD, Feature, Epic) fits best.

| Type | Signals |
|------|---------|
| **ML experiment** | hypothesis, model, training, metric, baseline, eval |
| **API QoL** | endpoint, response, latency, client, schema, backwards compat |
| **CI/CD** | pipeline, deploy, workflow, GitHub Actions, build, infra |
| **Feature** | user story, product behaviour, acceptance criteria |
| **Epic** | issuetype = Epic, large body of work, multiple child issues, quarter-long scope |

If the ticket is an Epic (Jira mode only), fetch child issues before proceeding to Step 3:

```bash
acli jira workitem search --jql 'parent = PROJ-123' --json
```

Group child issues by status (Done/Cancelled vs. open) and by theme (e.g. model training,
infra, API, experiments). This becomes the input for the Epic Breakdown Plan.

If genuinely ambiguous, ask the user to clarify before proceeding.

---

## Step 3: Generate the Plan

Produce a detailed plan using the structure for the detected type. Pull specific
values (metrics, thresholds, criteria) directly from the ticket — never invent them.

---

### ML Experiment Plan

```markdown
## Hypothesis
[Exact hypothesis from ticket — falsifiable, with expected direction and magnitude]

## Experiment Design
- **What changes:** [model components, training config, data pipeline]
- **What is controlled:** [everything held constant to isolate the variable]
- **Run configuration:** [framework, hardware, seed, reproducibility notes]

## Implementation Steps
1. Data preparation — [any preprocessing, splits, or augmentation needed]
2. Model changes — [architecture or config changes]
3. Training — [run command, wandb project/group, expected duration]
4. Evaluation — [eval script, dataset, how metrics are computed]

## Evaluation Criteria
| AC | Metric | Baseline | Success Threshold | Source |
|----|--------|----------|-------------------|--------|
| AC1 | [metric] | [value from ticket] | [threshold from ticket] | [ticket field] |

## Failure Criteria and Next Steps
- **Failure if:** [condition that clearly indicates the hypothesis is false]
- **Next steps on failure:** [from ticket, or derived — next hypothesis, ablation, stop]
```

---

### API QoL Plan

```markdown
## Current Behaviour
[Summary of what the API does today — status codes, payloads, latency if known]

## Proposed Change
[Interface definition: endpoint, method, request/response schema]

## Backwards Compatibility Analysis
- Breaking change: [yes/no and why]
- Migration required: [which consumers, what they need to change]
- Deprecation timeline: [if applicable]

## Affected Consumers
| Consumer | Impact | Migration needed |
|----------|--------|-----------------|
| [service/team] | [what breaks or changes] | [yes/no + notes] |

## Acceptance Criteria
- [ ] AC1: [contract condition — schema, status code or latency bound]
- [ ] AC2: [testable condition]

## Implementation Steps
1. [ordered steps]

## Test Plan
- Schema contract tests (AC1): [what to validate]
- Status code tests (AC…): [expected codes per scenario]
- Latency regression (AC…): [threshold and measurement method]
```

---

### CI/CD Plan

```markdown
## Current State
[What the pipeline/workflow does today]

## Target State
[What it will do after — be specific]

### Definition of Done
Exact, production-observable criteria — not "pipeline passes":
- [ ] AC1: [e.g. deploy job completes in <3 min on merge to main]
- [ ] AC2: [e.g. canary error rate stays below 0.1% for 10 minutes post-deploy]

## Implementation Steps
| Step | Description | Rollback point |
|------|-------------|---------------|
| 1 | [action] | [how to revert this step alone] |
| 2 | [action] | [how to revert this step alone] |

## Verification Steps
How to confirm this is working in production:
1. [observable check — specific metric, log, dashboard, or alert]
2. [...]

## Rollback Procedure
[Ordered steps to fully revert if the change causes a production incident]
```

---

### Feature Plan

```markdown
## User Story
[As a [role] I want [capability] so that [outcome]]

## Acceptance Criteria
- [ ] AC1: [testable condition]
- [ ] AC2: [testable condition]

## Technical Approach
[Architecture decisions, key components, data flow]

## Implementation Steps
1. [ordered steps]

## Out of Scope
- [explicit list — related things this ticket does NOT cover]

## Test Plan
- Unit: [what to test at the unit level]
- Integration: [what to test end-to-end]
- Manual verification: [what to check by hand before merging]
```

---

### Epic Breakdown Plan

```markdown
## Problem Statement
[Why this epic exists — the chronic issue or gap it addresses, and why it has no end today]

## Proposed Bounded Sub-Epics

| Sub-Epic | End Condition | Open Work | Done Work |
|----------|---------------|-----------|-----------|
| [name] | [observable, specific — not "improve X"] | [ticket keys] | [ticket keys] |

## Recurring Work → Process
[List any child issues that repeat on a cycle. These should become a documented
process/runbook rather than tickets in a perpetual epic. Each cycle gets its own
short-lived versioned epic, not a backlog item in a catch-all.]

## Child Issues Reassignment
| Ticket | Summary | Proposed Destination |
|--------|---------|---------------------|
| [key] | [title] | [sub-epic name or PROCESS] |

## Definition of Done for Each Sub-Epic
[For each proposed sub-epic, state the exact observable condition that closes it.
Never accept "ongoing" or "as needed" — every epic must have an end state.]
```

---

## Step 4: Module Interface Design

This step maps the plan's implementation steps to specific modules, their public
interfaces, and test boundaries. The output feeds directly into the Kanban slice
definitions in Step 5.

For each new or modified module in the plan, define:

| Module | Public Interface | Test Boundaries | Layer |
|--------|-----------------|-----------------|-------|
| `<file path>` | `<methods/types/functions exported>` | `<what to test at the module boundary>` | `<data/pure/edge/ui/integration>` |

Derive the module list from the implementation steps. For each step:
1. Identify which file(s) need to be created or modified
2. List the public API each module will expose
3. Define what constitutes a valid test boundary (inputs → outputs, side effects, error cases)
4. Tag the layer: `data` (schemas, types), `pure` (business logic), `edge` (I/O), `ui` (presentation), `integration` (wiring)

This module map is embedded in the Kanban board artifact as `module_interfaces` per slice.

---

## Step 5: Verify Plan Completeness

Before showing the plan to the user, run an automated verification against it:

1. **AC-to-Step traceability:** Does every acceptance criterion from the ticket have at least one implementation step that addresses it?
2. **Step-to-Verification traceability:** Does every implementation step have a corresponding test/verification section?
3. **Circular dependencies:** Are any steps in the plan mutually dependent on each other?
4. **TBD metrics (ML and CI/CD plans only):** Scan for "TBD", "to be determined", "to be defined" in metrics, thresholds, and criteria — this duplicates the Step 7 gate but is an earlier catch.

Run these checks against the generated plan text. If any issues are found, fix them in the plan before proceeding. If all checks pass, proceed.

If the plan is an Epic Breakdown, also verify: every sub-epic has an end condition, and no sub-epic is defined as "ongoing" or "as needed."

---

## Step 6: Decompose into Kanban Slices

After the plan is verified and the module interfaces are designed, decompose the work
into vertical slices. Each slice crosses all layers (data → pure → edge → UI → integration)
and delivers something testable.

Group the module interfaces from Step 4 into slices by dependency order:

1. Identify modules with no dependencies — these form the first slice(s)
2. Group remaining modules by their dependency chain
3. Assign each slice an ID, title, description, and mode

**Slice rules:**
- Each acceptance criterion → at least one slice that addresses it; each slice lists
  the criteria it delivers in `acs`
- **Every slice defaults to `mode: afk`** — autonomous execution, no per-slice human gates
- `mode: hitl` is only for work that explicitly requires human review before proceeding. Justify every `hitl` slice in its `description`; when in doubt, use `afk`
- Slices with no blocking dependencies can run concurrently — that is derivable
  from `blocked_by: []`, so it needs no separate tag
- Slices that block others should have their `blocks` field set

Example vertical slice decomposition:

```yaml
slices:
  - id: 1
    title: "Define types and schemas"
    description: "Core data types that all downstream modules depend on"
    mode: afk
    acs: [AC1]
    blocks: [2, 3]
    blocked_by: []
    module_interfaces:
      - module: "src/models.py"
        public_interface: "Item(BaseModel), ItemCreate(Item), ItemUpdate(Item)"
        test_boundaries: "Construction, validation, serialization"
  - id: 2
    title: "Implement business logic"
    description: "Pure domain logic for item processing"
    mode: afk
    acs: [AC2]
    blocks: [5]
    blocked_by: [1]
    module_interfaces:
      - module: "src/service.py"
        public_interface: "process_item(item: Item) -> Result, validate_schema(data: dict) -> Item"
        test_boundaries: "Happy path, edge cases, error states"
  - id: 3
    title: "Add API endpoints"
    description: "REST endpoints for CRUD operations"
    mode: afk
    acs: [AC2, AC3]
    blocks: [5]
    blocked_by: [1]
    module_interfaces:
      - module: "src/api.py"
        public_interface: "POST /items, GET /items/{id}, DELETE /items/{id}"
        test_boundaries: "Status codes, payload validation, auth errors"
```

---

## Step 7: Present for Approval

Lead with what the user must judge: the acceptance criteria, the out-of-scope list,
and the traceability from Steps 5 and 6 as one table mapping each criterion to the slice that
delivers it and the test that proves it. Append the same table to the plan as
`## Traceability (AC → slice → test)`, so it lands in `plan.md`:

```markdown
| AC | Slice | Test |
|----|-------|------|
| AC1 | 1 | `tests/test_x.py::test_y` |
| AC2 | 2, 3 | manual: <what to check> |
```

Then show the full plan and the Kanban board decomposition.

**For ML experiment and CI/CD plans only, scan success metrics and thresholds for
placeholder values before asking for approval.** Check the Evaluation Criteria
table (ML plans) and Definition of Done (CI/CD plans) for:
- The literal string "TBD" or "to be determined" or "to be defined"
- Blank / empty threshold cells
- Qualitative-only descriptions with no numeric bound (e.g. "improves performance", "reduces latency", "better than baseline")

If any are found, do NOT show the approval prompt. Instead show:

```
BLOCKED: The following metrics have no numeric threshold and cannot be used to
evaluate experiment success or failure:

- [metric name]: "[current placeholder value]"

Please provide a specific numeric threshold for each before this plan can be approved
(e.g. "AUC-ROC ≥ 0.85" rather than "improves AUC-ROC").
```

Only show the approval prompt once all thresholds are concrete and numeric (or
explicitly N/A with a stated reason). Feature, API QoL and Epic plans skip this
gate — their acceptance criteria are testable conditions, not numeric thresholds.
A company ticket (a Jira key that is not an epic) skips this approval — see 1b — and
goes straight to Step 8 unless something made you stop and ask.

The prompt names what approval does in the current mode:

- **Jira key:** *"Does this plan look right? Say 'approved' to post it as a Jira comment and write `plan.md` and `board.md`, or tell me what to adjust."*
- **Slug:** *"Does this plan look right? Say 'approved' to write `plan.md` and `board.md`, or tell me what to adjust."*

Do not write anything yet.

---

## Step 8: Write Artifacts

For a slug or the Step 7 prompt, the user must say "approved", "yes", "lgtm", or
similar; if they ask for changes, revise the plan and show the updated version. A
company ticket (1b) writes its artifacts without waiting — it reached this step only
because nothing made you stop and ask.

Save the approved plan Markdown once. The same file feeds the Jira comment (8b)
and `plan.md` (8c), so the two never drift:

```bash
PLAN_MD=$(mktemp --suffix=.md)
cat > "$PLAN_MD" <<'EOF'
[paste the full approved plan markdown here — no # Title line, no frontmatter]
EOF
```

### 8a. Make sure the folder is ignored

`$DIR` is the folder resolved in Step 1. First make sure `.agents/` ignores its own
state:

<!-- agents-gitignore:begin — shared verbatim across every skill that writes into .agents/; make lint-agents checks identity -->
```bash
# .agents/ is agent state: ignore everything except the shared, tracked files.
mkdir -p .agents
[ -f .agents/.gitignore ] || printf '*\n!.gitignore\n!conventions.md\n!review.md\n' > .agents/.gitignore
```
<!-- agents-gitignore:end -->

```bash
mkdir -p "$DIR"
```

### 8b. Write to Jira (Jira key mode only)

Skip this step entirely in slug mode — there is no Jira ticket to comment on.

First check available flags:

```bash
acli jira workitem comment --help
```

Then convert the plan to Atlassian Document Format (ADF) and post it. The converter
sits beside this `SKILL.md`; OpenCode exposes no skill-directory substitution, so
use its deployed path:

```bash
# Resolve this skill's directory
SKILL_DIR="$HOME/.config/opencode/skills/arch"

# Convert to ADF JSON, guarding against a converter hang
PLAN_JSON=$(mktemp)
if timeout 10 python3 "$SKILL_DIR/md_to_adf.py" "$PLAN_MD" "$PLAN_JSON"; then
  acli jira workitem comment create --key PROJ-123 --body-file "$PLAN_JSON"
else
  echo "ADF conversion failed or timed out — posting the plan as plain text instead."
  acli jira workitem comment create --key PROJ-123 --body-file "$PLAN_MD"
fi
rm -f "$PLAN_JSON"
```

Confirm the comment was posted and show the ticket URL or key.

### 8c. Write `plan.md`

Write the same approved Markdown plan at `$DIR/plan.md` with its metadata in
frontmatter. `TICKET` and `PARENT` come from Step 1 (empty when the slug mode has
neither); add `JIRA_COMMENT="<url>"` when 8b returned one:

```bash
cp "$PLAN_MD" "$DIR/plan.md"
~/.agents/bin/fm set "$DIR/plan.md" title "Plan: <title>"
~/.agents/bin/fm set "$DIR/plan.md" ticket "${TICKET:-}"
~/.agents/bin/fm set "$DIR/plan.md" parent "${PARENT:-}"
[ -n "${JIRA_COMMENT:-}" ] && ~/.agents/bin/fm set "$DIR/plan.md" jira_comment "$JIRA_COMMENT"
rm -f "$PLAN_MD"
```

Check the frontmatter with `~/.agents/bin/fm keys "$DIR/plan.md"`; it must list
`title` (plus `ticket`, `parent` and `jira_comment` when set). No conversion step.

### 8d. Write `board.md`

`board.md` holds every slice's definition and its state. `@build` advances it with
line-oriented `sed` on the fixed `- key: value` list and validates it with
`board-check`, so keep the shapes exact:

- One `## Slice <N>: <title>` heading per slice, numbered from 1 with no gaps, all
  starting as `- status: TODO`.
- Immediately below the heading, one `- key: value` line for each required field:
  `status` (`TODO`, `DOING`, `DONE` or `SKIPPED`), `mode` (`afk` or `hitl`),
  `blocks` and `blocked_by` as space-separated slice numbers (empty when none),
  `acs` as the space-separated criteria the slice delivers (e.g. `AC1 AC3`), and
  `commit` always present and empty.
- Then the description (justify every `afk` there) and a `### Module interfaces`
  list. Write Markdown inline code (`path`) for paths and identifiers.

```markdown
# Board: <title>

## Slice 1: <slice title>
- status: TODO
- mode: afk
- blocks: 2 3
- blocked_by:
- acs: AC1
- commit:

<what this slice delivers; for afk, why it is safe to run unattended>

### Module interfaces
- `<path>` — <public interface>. Tests: <test boundaries>

## Slice 2: <slice title>
- status: TODO
- mode: afk
- blocks:
- blocked_by: 1
- acs: AC2 AC3
- commit:

<description>
```

Then set its frontmatter fields with `~/.agents/bin/fm set` (`title`, `created`;
`ticket` and `parent` when known — company work carries `ticket: <KEY>`), check it,
and fix any reported line before finishing:

```bash
~/.agents/bin/fm set "$DIR/board.md" title "Board: <title>"
~/.agents/bin/fm set "$DIR/board.md" created "<ISO 8601 timestamp, UTC>"
~/.agents/bin/fm set "$DIR/board.md" ticket "${TICKET:-}"
~/.agents/bin/fm set "$DIR/board.md" parent "${PARENT:-}"
~/.agents/bin/board-check "$DIR/board.md"
```

`@build` reads `plan.md` and `board.md` from this folder to pick and resume
slices. Run `/clear` before `@build` to start implementation in a fresh context
window.

---

## Quality Bar

A good plan should:
- Use exact values from the ticket (metrics, thresholds, criteria) — never invent them
- Be executable: someone unfamiliar with the ticket can follow the steps
- Be proportionate: a small QoL change doesn't need 5 pages; an ML experiment does
- Surface risks or ambiguities the ticket author may have considered
- Leave the "out of scope" section explicit, not implied
- Decompose into vertical slices where each slice delivers something testable
- **Default every slice to `mode: afk`** for autonomous execution; justify every `hitl` slice
