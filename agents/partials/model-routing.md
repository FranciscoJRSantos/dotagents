## Review model routing

Pick the reviewer model by pass and plane — pass it as the subagent's `model` on
every call, never rely on the agent's default:

| Pass   | Covers                                           | Company                      | Personal                    |
|--------|--------------------------------------------------|------------------------------|-----------------------------|
| Slice  | Every slice: diff plus that slice's criteria     | `claude-agent/sonnet#medium` | `opencode-go/glm-5.3-flash` |
| Branch | Once per MR: cross-slice, risk, not-covered list | `claude-agent/sonnet#high`   | `opencode-go/glm-5.3-flash#high` |

Fallbacks when the branch model is unavailable: `claude-agent/opus#high` (company),
`opencode-go/kimi-k3.1-pro` (personal). Colleague MRs use the company branch pass.
The personal branch pass stays on a Flash model to fit the Go weekly quota; use
`opencode-go/glm-5.4#high` only when the user asks for it on a risky branch.

**Company code never goes to an `opencode-go` model.** It is company code when the
work folder's frontmatter carries `ticket:`, the branch holds a Jira key, or `origin`
is the company GitLab; when unsure, use the company column. The company plane has
one model family, so there the rule is "a different model", not "a different family".
See global `AGENTS.md` → "Model routing".
