# Finding schema and interface sheet

Shared by `@assess`, `assess-surveyor`, `assess-verifier`, `rank.py` and
`findings_md.py`. Defined once here; every other file points at this one.

## Finding record (D6)

One finding is a Markdown heading followed by a `- key: value` list. The surveyor
writes it under `## Findings`; `findings.md` adds `triage` and `owner` later.
Write Markdown inline code (backticks) for paths and identifiers.

```markdown
### <short title, imperative or noun phrase>

- id: <repo>-<NN>
- repo: <repo>
- path: <file path from the repo root>
- lines: <start>-<end>
- kind: debt | improvement | refactor | arch-gap
- tags: <one or more of: security phi data-correctness ml-lens contract reliability maintainability performance>
- rule: <named anti-pattern from the surveyor frame, or "other">
- impact: <1-5>
- interest: <1-5>
- effort: <1-5>
- confidence: <0-100>
- claim: <one sentence a reader can falsify>
- evidence: `<path>:<line>` — <what the code shows, no raw log lines or payloads>
- proposal: <what to change, one sentence>
```

Rules:
- `impact`, `interest` and `effort` are integers 1-5. `priority = impact * interest / effort`.
- `path`, `lines` and the evidence citation must exist in the repo; a finding without a citation is dropped by `findings_md.py build`.
- Evidence quotes code or config, never data: no MRN, SSN, DOB, email, phone or log line.
- Write Markdown inline code (backticks) for paths, identifiers and citations in prose.

## Interface sheet (D3)

Appended to every `surveys/<repo>.md` under `## Interface sheet`. Each entry ends in a
citation `` `<path>:<line>` ``.

```markdown
## Interface sheet

### Exposes
- `GET /v1/patients` (HTTP) — `app/routes.py:42`
- `queue:intake-events` (SQS producer) — `app/publish.py:17`

### Consumes
- `PATIENT_API_URL` → patient-service (HTTP) — `app/client.py:9`
- `queue:billing-events` (SQS consumer) — `app/worker.py:31`

### Config
- `DATABASE_URL` (env, required) — `config/settings.py:5`
- `s3://<bucket>/models/` (data contract, read) — `app/model_store.py:12`
```

Rules:
- List what the code declares, not what it probably does. If a value is built at runtime, write the pattern and cite the builder.
- One line per endpoint, queue, topic, bucket prefix, table or env var that crosses the repo boundary.
