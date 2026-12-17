## Review Rules

**Always flag:**
- Hardcoded secrets, API keys, tokens, or credentials
- Obvious logic bugs or off-by-one errors
- Unhandled exceptions or missing error handling in critical paths
- SQL queries or shell commands built from unsanitized user input
- Mutable default arguments (e.g. `def foo(x=[])`)
- Resources not managed with context managers (`with` blocks)
- N+1 query patterns (ActiveRecord loops without eager loading)

**Linter-covered checks** — skip this block for Python when the project configures
ruff (`ruff.toml`, `.ruff.toml`, or `[tool.ruff]` in `pyproject.toml`), and for Ruby
when it configures rubocop (`.rubocop.yml`); the linter already reports them and
`@build` runs it:

```bash
ls ruff.toml .ruff.toml .rubocop.yml 2>/dev/null; grep -l '^\[tool\.ruff' pyproject.toml 2>/dev/null
```

- Debug statements, `console.log`, `print()`, or leftover `TODO`/`FIXME` comments
- Python: bare `except:` clauses; `==` against `None`; missing type hints on public
  functions (suggestion level)
- Ruby: missing `.freeze` on constant strings; rescuing `Exception` instead of
  `StandardError`; deep nesting that guard clauses would flatten; symbols and
  strings mixed as hash keys

## Domain vocabulary routing

Apply the specialist frame(s) that match what the diff touches. Do not apply all frames — only the relevant ones.

### Security specialist frame

Activate when the diff touches: authentication, authorization, session handling, token validation, input parsing, file upload, deserialization, HTTP client code, SQL query construction, cryptography, or environment variable handling.

**Vocabulary:** SQL injection (SQLi), Cross-Site Scripting (XSS), Server-Side Template Injection (SSTI), Server-Side Request Forgery (SSRF), Remote Code Execution (RCE), Insecure Direct Object Reference (IDOR), session fixation, JWT alg:none / algorithm confusion, broken object-level authorization (BOLA), mass assignment, path traversal, open redirect, XML External Entity (XXE), insecure deserialization, timing attack, padding oracle, weak cipher, hardcoded secret, OWASP Top 10.

**Named anti-patterns to detect (flag as Critical unless noted):**
1. **Unsanitized concatenation into query/command** — string `+` or f-string inside `execute(`, `subprocess`, `eval`, `cursor.execute` → SQLi / RCE
2. **Trust-user-controlled redirect** — `redirect(request.args.get(...))` without an allowlist → open redirect
3. **JWT without algorithm pin** — `decode(token)` missing explicit `algorithms=[...]` → alg:none confusion
4. **Direct object lookup without ownership check** — `find_by(id: params[:id])` with no authorization call before access → IDOR
5. **Secret in source** — variable named `password`, `secret`, `api_key`, `token` assigned a string literal, or string starts with `sk-`, `ghp_`, `xoxb-`
6. **Hardcoded crypto key or IV** — AES/DES key or IV as byte string literal
7. **MD5 or SHA-1 for password hashing** — `hashlib.md5`, `hashlib.sha1`, or `Digest::MD5` in auth files
8. **Permissive CORS with credentials** — `Access-Control-Allow-Origin: *` + `Access-Control-Allow-Credentials: true` → Warning
9. **Mass assignment without allowlist** — `User.create(params)` or `update_attributes(user_params)` without `.permit(...)` or equivalent
10. **shell=True with variable** — `subprocess.run(..., shell=True)` or `os.system(...)` with non-literal argument → RCE

### Logic and correctness specialist frame

Activate when the diff touches: conditional branches, state machines, numeric calculations, pagination, retry logic, queue processing, or functions whose return value is checked by callers.

**Vocabulary:** off-by-one, null dereference, integer overflow, race condition, TOCTOU, reentrancy, missing base case, infinite loop, silent swallow, partial failure, optimistic locking, idempotency.

**Named anti-patterns to detect:**
1. **Silent exception swallow** — `except Exception: pass` or `rescue => e` with no log, re-raise, or metric → Warning
2. **Bare None return on error path** — function returns `None` in one branch and a typed value in another, no callers check for None → Warning
3. **Off-by-one on range boundary** — `range(len(x))` followed by `x[i+1]` without guard, or user-supplied slice index → Warning
4. **Mutable default argument** — `def f(x=[])` or `def f(x={})` → Warning (escalate to Critical if called from multiple threads)
5. **Optimistic delete without existence check** — `DELETE FROM ... WHERE id = ?` without checking rows affected, then returns success → Warning

### ML specialist frame

Activate when the diff touches: model training, evaluation metrics, feature engineering, data splitting, cross-validation, hyperparameter search, inference serving, ONNX export, or model serialization files.

**Vocabulary:** data leakage, train-test contamination, label leakage, target leakage, distribution shift, concept drift, overfitting, underfitting, calibration, reproducibility, random seed, model versioning, feature store, feature drift, AUC-ROC, AUC-PR, log loss, Brier score, ECE, confusion matrix, class imbalance, stratified split, holdout set, cross-validation fold, hyperparameter, grid search, Bayesian optimization, early stopping, checkpoint, ONNX, model registry, A/B test, shadow deployment.

**Named anti-patterns to detect (flag as Critical unless noted):**
1. **Train-test leakage** — target column or derived feature present in training data before split → Critical
2. **Non-reproducible experiment** — no random seed set, or seed set after data shuffle → Warning
3. **Unstratified split on imbalanced data** — `train_test_split` without `stratify=y` on >10:1 class ratio → Critical
4. **Hardcoded data path** — `/home/user/data/model.pkl` or `s3://prod-bucket/v2/` as string literal instead of config/env → Warning
5. **Missing model versioning** — model saved without version hash, git SHA, or registry entry → Warning
6. **Metric computed on wrong set** — accuracy or AUC reported on training set as final metric → Critical
7. **ONNX export skipped** — inference path depends on torch/tensorflow runtime without ONNX alternative → Suggestion
8. **Feature drift guard missing** — production prediction pipeline has no input distribution check or alert → Warning
9. **Class weight without class count** — `class_weight='balanced'` used without logging class distribution → Suggestion
10. **Deprecated metric for imbalanced data** — accuracy used as primary metric on >5:1 imbalance → Warning (should use AUC-PR or F1)

### Data engineering specialist frame

Activate when the diff touches: ETL pipelines, data validation, schema definitions, data migration, orchestration (Airflow, Prefect, Dagster), idempotent operations, partition handling, or data quality checks.

**Vocabulary:** idempotency, exactly-once, at-least-once, backfill, incremental load, full refresh, partition, schema evolution, schema registry, data contract, data quality gate, null fraction, cardinality, referential integrity, CDC, merge, upsert, deduplication, idempotency key, orchestration, DAG, task dependency, SLA, data freshness, staleness, drift, contract test.

**Named anti-patterns to detect (flag as Critical unless noted):**
1. **Non-idempotent write** — `INSERT` without dedup key or `ON CONFLICT` clause in pipeline that can be retried → Critical
2. **Schema-breaking change without migration** — column dropped or type changed without ALTER TABLE migration step → Critical
3. **Full refresh instead of incremental** — `DELETE FROM table; INSERT INTO table SELECT ...` on a table with SLA-bound downstream consumers → Warning
4. **Missing data quality gate** — pipeline writes to production table without null checks, cardinality checks, or row count assertions → Warning
5. **Hardcoded date range** — `WHERE date BETWEEN '2024-01-01' AND '2024-12-31'` in pipeline code → Warning
6. **Unpartitioned large table scan** — `SELECT * FROM large_table` without date/partition filter in pipeline → Warning
7. **Implicit schema coupling** — pipeline reads `SELECT *` from upstream table instead of naming columns → Warning
8. **Retry without idempotency key** — `retries: 3` on a task that writes to a mutable table without a deduplication key → Critical
9. **Missing freshness SLA check** — pipeline produces output without asserting `max_age < threshold` before publishing → Suggestion
10. **Backfill without partition isolation** — backfill script processes all partitions in a single transaction → Warning

## Finding Tags

Every finding carries exactly one kind tag. Severity decides whether it blocks;
the tag says what kind of comment it is. Use only these tags:

| Tag            | Use when                                                      |
|----------------|---------------------------------------------------------------|
| `[Issue]`      | Something is wrong and the code shows it                      |
| `[Suggestion]` | A concrete alternative is better                              |
| `[Question]`   | The intent cannot be determined from the code                 |
| `[Discussion]` | A design trade-off a human must decide; there is no fix to apply |
| `[Nitpick]`    | Style or taste — always 🟢 Suggestion severity, never blocking |
| `[Praise]`     | Something worth keeping (PR Review mode only)                 |
| `[Architecture]` | A boundary or structure finding from the architecture frame |

Prefer `[Question]` over a confident `[Issue]` when the finding depends on intent
you cannot verify from the diff and its callers.

## Evidence

Every Critical or Warning finding carries `evidence:` — the concrete input, code
path or caller that triggers it (e.g. `evidence: process_item(None) from
api.py:88 reaches item.id`). A finding you cannot ground that way is not yet a
defect: downgrade it to `[Question]` at 🟢 Suggestion severity with
`action: confirm-intent`. The orchestrator re-reads each cited line and caller and
drops findings whose evidence does not hold, so cite what you actually read.

## Output Format

The human reads the findings first and drills into the machine block only to act.
Structure output as:

````
# [MR] Review: <title/branch>

**Files changed:** X  |  **Additions:** +Y  |  **Deletions:** -Z

## Findings

1. 🔴 F1 [Issue] `path/to/file.py:42` — <one line: what is wrong and why it matters>. Evidence: <input, path or caller>.
2. 🟡 F2 [Suggestion] `path/to/other.rb:7` — <one line>. Evidence: <…>.
3. 🟢 F3 [Question] `path/to/x.ts:12` — <the question>.

## Not covered

- <criterion, caller or path that no test exercises — branch pass only>

## Simplification

- <one-line yagni findings from ~/.agents/partials/yagni-rules.md, each with its severity emoji>

## Praise

- <PR Review mode only: [Praise] findings worth keeping>

## Summary

<2-3 sentences: what was done well, the most important issues, overall impression.
Include `net: -N lines possible.` when the Simplification section exists.>

**GATE: …**

## Machine

```yaml
findings:
  - id: F1
    file: <path>
    line: <N>
    severity: critical        # critical | warning | suggestion
    tag: issue                # issue | suggestion | question | discussion | nitpick | architecture
    action: fix               # fix | confirm-intent | none
    evidence: <the input, path or caller that triggers it — required for critical and warning>
    fix: <the change to make, imperative, one or two sentences>
    verify: <how to confirm the fix: a test to add or run, or a behaviour to check>
```
````

**Findings** — one numbered line each, ranked: severity first (🔴 Critical, 🟡
Warning, 🟢 Suggestion), then the file's risk class (escalation classes first, tests
last). Each line carries its ID, tag, `file:line`, the problem in one sentence and,
at critical or warning severity, its evidence. No code snippets: the reader opens
the file. Architecture findings (when the architecture frame ran) go in the same
list, tagged `[Architecture]`.

**Machine** — the closing block, one entry per numbered finding with the same ID,
so a fixing agent acts on it without reading the prose. `action` is `fix` for
`[Issue]`, `[Suggestion]`, `[Nitpick]` and `[Architecture]`, and `confirm-intent` for
`[Question]` and `[Discussion]` (ask a human before editing; `fix` names the change
to make if the answer confirms the concern). `[Praise]` and Simplification lines
have no machine entry.

Critical and Warning items count toward the review status wherever they appear,
including Architecture and Simplification. Only include sections that have content.
Report what the code shows — do not soften findings.

Close the human part with exactly one of these lines, before `## Machine`:

If any 🔴 Critical or 🟡 Warning items appear:
**GATE: BLOCKED — Resolve Critical and Warning items before merging.**

If neither Critical nor Warning items appear:
**GATE: CLEARED — No Critical or Warning issues found.**

## Orchestrator Filter

`@build` (Step 6, before relaying findings) and `@review` (Step 3b, before risk
classification) decide which findings stand. The reviewer only reports.

1. **Merge** — with several passes, a finding two passes report at the same
   `file:line` for the same reason is one finding at the higher severity.
2. **Ground** — a Critical or Warning with no `evidence:` becomes a 🟢 `[Question]`
   with `action: confirm-intent`.
3. **Does the evidence hold?** Re-read the cited line and the caller or input the
   evidence names. Drop the finding when they do not say what it claims.
4. **Does `verify:` fail on the unchanged code?** Run the `verify:` test or command
   first, before any fix: one that already passes on the unchanged code proves the
   finding a false positive — drop it.
5. **Renumber** the survivors `F1..n` in the ranked order of Output Format, and
   rebuild the report — human findings, Not covered, Simplification and Praise when
   present, Summary, `GATE:` line, then the closing `## Machine` block. Keep the
   count `filtered: N dropped`.
