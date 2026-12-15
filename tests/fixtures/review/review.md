# Review: feat/example

**Files changed:** 3  |  **Additions:** +40  |  **Deletions:** -6

## Findings

1. 🔴 F1 [Issue] `app/auth/session.py:42` — expired tokens are accepted because the expiry check compares naive and aware datetimes. Evidence: `refresh()` from `api/routes.py:88` passes an aware `now`.
2. 🟡 F2 [Issue] `app/billing/invoice.py:17` — a failed charge returns `None`, which `send_receipt` dereferences. Evidence: `charge(card=None)` path in `billing/jobs.py:31`.
3. 🟢 F3 [Question] `app/models/user.py:9` — is `email` meant to be case-sensitive here?

## Not covered

- AC3: no test drives the expired-token branch.
- `billing/jobs.py:31` caller has no test.

## Summary

Two grounded defects on the auth and billing paths; one open question.

**GATE: BLOCKED — Do not merge until Critical items are resolved.**

## Machine

```yaml
findings:
  - id: F1
    file: app/auth/session.py
    line: 42
    severity: critical
    tag: issue
    action: fix
    evidence: refresh() from api/routes.py:88 passes an aware now
    fix: Compare aware datetimes on both sides of the expiry check.
    verify: Add a test that an expired token is rejected.
  - id: F2
    file: app/billing/invoice.py
    line: 17
    severity: warning
    tag: issue
    action: fix
    evidence: charge(card=None) path in billing/jobs.py:31
    fix: Raise ChargeFailed instead of returning None.
    verify: Test send_receipt is not called after a failed charge.
  - id: F3
    file: app/models/user.py
    line: 9
    severity: suggestion
    tag: question
    action: confirm-intent
    fix: Lower-case email before lookup if case-insensitive matching is intended.
    verify: Test lookup with mixed-case email.
```
