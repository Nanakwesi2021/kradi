# AI safety (Phase 12)

## Non-negotiables and where they are enforced

| Rule | Enforcement | Evidence |
|---|---|---|
| AI never writes to the ledger | Assistant tools are read-only; `propose_payment` returns a proposal; execution is `POST /api/accounts/:id/payment` after the merchant taps Confirm | `ai-assistant.test.ts › AI action`; source scan test; browser QA (proposal wrote nothing, confirm wrote one `merchant_app` payment) |
| AI never bypasses authorization | Each tool runs `requirePermission` with the session's staff role; admin intelligence uses `intelligence.view/review`, `ai.view` | `› permissions`, `intelligence.test.ts › intelligence center` |
| No cross-tenant access | Merchant context comes from the session; every tool query is `shop_id = ctx.shop.id`; ids in the question are ignored | `› tenant isolation` |
| Prompt injection cannot change tools | Tools are chosen by code from a closed intent list; the model can only return a read intent; user text never reaches a tool as an instruction | `› prompt injection` (question and customer-name variants) |
| No unvalidated model output | `ModelIntentSchema` (`.strict()`, enums only); JSON must be the whole reply | `› model output is validated` |
| No invented numbers | Answers are translation keys + database values; money is formatted client-side by `formatMoney` | `› financial question` (compared to direct SQL) |
| No automatic punishment | Detectors and churn only create records; review changes only the record | `› flags a large transaction … does nothing else` (money fingerprint, shop, merchant unchanged) |
| No credit scoring, no labels | No score fields; merchant texts are facts ("Payment overdue", "Last payment: 45 days ago") | `› never labels people`; `› customer facts` |
| No automatic credit-limit change | No intelligence code calls `updateCreditLimit` | source scan |
| Bounded spend | Per-shop daily quota, platform daily budget, 4 s timeout, 60 output tokens | `› quota…`, `› model fallback … budget` |
| AI optional | Flags default off for assistant, automation and provider calls | `› AI unavailable or off` |

## Action policy (§33)

`READ` → tool returns authorised data. `RECOMMEND` → proposal (audited as `ai.action_proposed`). `CONFIRM` → the merchant taps Confirm in the UI. `EXECUTE` → the existing payment service (validation, idempotency with the proposal's `operationId`, ledger, audit). `AUDIT` → `audit_logs` + `ai_usage_events`. There is no EXECUTE tool.

## Human oversight (§44)

Fraud/security alerts, financial anomalies, churn interventions and support escalations are review records or lists. The only actions are the pre-existing, permissioned admin workflows (suspension with step-up, two-person corrections, incidents, case updates).

## Merchant language (§11, §45)

Reminder text is the existing reviewed SMS template; no model writes customer messages (AI-generated messaging is **not enabled**). Merchant insight sentences are fixed translations with numbers, reviewed in EN/FR/AR.
