# Risk Classifier

Risk classification for `@review`. Auto-detects escalation patterns from diff + codebase
structure. Progressive learning from review outcomes.

---

## Escalation Classes

Classify each file change into one of these classes. A change escalates if it touches
any of these patterns:

| Class | Patterns | Escalate? |
|-------|----------|-----------|
| **Auth** | Authentication, authorization, session handling, token validation, password hashing, JWT, OAuth | ✅ Always |
| **Billing** | Payment processing, subscription logic, pricing, invoicing, refund calculations | ✅ Always |
| **Schema** | Database migrations, schema changes, column drops/renames, index changes | ✅ Always |
| **Security** | Input sanitization, SQL injection prevention, XSS prevention, CSRF tokens, CORS config | ✅ Always |
| **Migrations** | Data migrations, backfill scripts, ETL pipelines | ✅ Always |
| **Crypto** | Encryption, hashing, key management, certificate handling | ✅ Always |
| **External APIs** | Changes to third-party API integrations, webhook handlers | ⚠️ If contract changes |
| **Config** | Environment variables, feature flags, deployment config | ⚠️ If production-affecting |
| **Tests** | Test-only changes, test infrastructure | ❌ Never |
| **Docs** | Documentation, comments, README updates | ❌ Never |
| **Refactor** | Code reorganization, naming changes, no behavioral change | ❌ Never |

---

## Auto-Detect Patterns (First Run)

On first `@review` invocation for a codebase, scan for sensitive areas and write
patterns to `.agents/review.md`:

```bash
# Scan for auth modules
find . -type f \( -name '*auth*' -o -name '*session*' -o -name '*token*' \) \
  -not -path '*/node_modules/*' -not -path '*/.git/*' | head -20

# Scan for billing/payment modules
find . -type f \( -name '*payment*' -o -name '*billing*' -o -name '*subscription*' \) \
  -not -path '*/node_modules/*' -not -path '*/.git/*' | head -20

# Scan for migration files
find . -type f -name '*migration*' -o -name '*migrate*' \
  -not -path '*/node_modules/*' -not -path '*/.git/*' | head -20
```

Write detected patterns to `.agents/review.md`:

```markdown
## Auto-Detected Patterns

### Auth modules
- src/auth/**
- src/middleware/session.py
- lib/token_validation.rb

### Billing modules
- src/payments/**
- src/billing/invoices.py

### Schema changes
- db/migrations/**
- alembic/versions/**
```

Subsequent `@review` invocations load these patterns and check the diff against them.

---

## Progressive Learning

When the user overrides a risk classification (e.g. says "this didn't need review"),
update `.agents/review.md` with the learned pattern:

```markdown
## Learned Patterns

### False positives (don't escalate)
- src/auth/utils.py — helper functions, no security impact (learned 2026-11-08)

### False negatives (escalate)
- src/config/features.py — feature flag changes affect production (learned 2026-11-08)
```

Load learned patterns on every `@review` invocation and apply them before static classes.

---

## Escalated Conversation

When risk is escalated, the conversation opens with this one-liner; `@review` Step 5
owns the full escalated layout (files by risk and Not covered before any finding):

```
Files: <N> | Risk: <reason> | Checks: <pass|fail|not-run>
```

Examples:

```
Files: 3 | Risk: auth module changed (session.py) | Checks: pass
Files: 1 | Risk: schema migration (add_column) | Checks: pass
Files: 5 | Risk: billing logic + external API | Checks: fail
```

The full review report goes to the artifact. Conversation is routing only.

---

## Classification Logic

After the reviewer passes return and `@review` has filtered them (Step 3b),
auto-pass only when all three hold:

1. **Checks pass** — `CHECKS=pass`, reused from the stamp or run by `@review`.
2. **No Critical or Warning after the filter** — findings whose evidence did not hold
   are already gone; ungrounded ones are already `[Question]`.
3. **No escalation class** — in order:
   1. **Learned patterns** — a file matching a learned false positive does not count;
   2. **Escalation classes** — any file in an escalation class above escalates;
   3. **Heuristics** — file count > 10 or changes spanning > 3 directories escalate.

Otherwise escalate, and name the deciding check, finding or class in
`RISK_REASON`.

---

## Integration with @review

The `@review` skill loads this partial and applies the classification after the reviewer
passes return and Step 3b has filtered them. The reviewer always runs; the classifier
decides whether the user sees the escalated layout or a one-line auto-pass.
