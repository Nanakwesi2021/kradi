# AI data policy (Phase 12 §38)

## What leaves KREDI

Only when **all** of these hold: `ai_model_provider` flag on, `ANTHROPIC_API_KEY` set, today's estimated spend under budget, and the rule parser could not classify the question.

| Sent | Why | Where | Retention |
|---|---|---|---|
| A fixed system instruction (no data) | Define the classification task | Anthropic Messages API (`api.anthropic.com`) | Per the provider's API terms; KREDI keeps nothing of the call except metadata |
| The merchant's question after `minimiseForProvider`: every digit sequence → `[n]`, phone → `[phone]`, email → `[email]`, `K-…` reference → `[reference]`, long tokens → `[token]` | Classify into a read intent | same | same |

**Never sent:** customer names, phone numbers, balances, transactions, shop names or ids, staff data, credentials, configuration. Tools run inside KREDI after classification; their results go to the merchant only. A test asserts the provider receives no digits and no customer name (`ai-assistant.test.ts › model fallback`).

Status: **no provider is configured**, so today nothing is sent anywhere.

## What KREDI stores

`ai_usage_events`: shop, user, feature, intent, provider, model, status, policy decision, tools requested/executed, token counts, latency, estimated cost, time. **No prompt or answer text.** With `ai_logging_level = minimal` the tool lists are dropped. Rows older than `ai_usage_retention_days` (default 90) are deleted by the scheduler. Usage rows are not financial or audit records; proposals are additionally in `audit_logs` (immutable).

Anomaly records mask phone numbers (`+21261••••44`) and use a hash in their dedupe key. Support case summaries pass through `redact()` before display.
