# Where to look first

`@review` uses this to pick the places it walks the user through, and the reviewer uses it
to order files. The repo's `.agents/review.md` comes first: a learned pattern there
overrides this table.

| Class | What it covers |
|---|---|
| **Patient data** | reading, storing, logging or moving clinical notes or identifiers |
| **Production model** | what gets deployed or served: aliases, thresholds, features, rollback |
| **Contract** | API or table schema, message format, anything another repo or team reads |
| **Data change** | migrations, backfills, ETL writes, anything that cannot be undone |
| **Auth** | authentication, authorization, sessions, tokens, OAuth |
| **Security** | input handling, queries built from input, CORS, cryptography, secrets |
| **Billing** | pricing, invoices, refunds |
| **Production config** | environment variables, feature flags, deployment |

After these, business logic and data flow. Then code with no test, or that departs from the
board's approach. Tests, docs and renames come last and never need a place in the walk.

Learned patterns, in `.agents/review.md`:

```markdown
## Learned Patterns
- <file pattern>: <look here | skip>, <reason> (<date>)
```
