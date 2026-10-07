# Intelligence data governance (Phase 18 §27–§28, §47, §72–§73)

## Ownership, purpose, access, retention

| Data | Owner | Purpose | Access | Retention |
|---|---|---|---|---|
| Features (snapshot in predictions) | Platform owner | Explain and evaluate predictions | `intelligence.view` (admin); merchant sees only facts about own shop | With the prediction |
| `intelligence_predictions` | Platform owner | Shadow evaluation, outcomes, drift, fairness; active outputs | Admin `intelligence.view`. Merchants see only the insight derived from an ACTIVE model, for their own shop | `intelligence_prediction_retention_days` (365), then deleted by the job |
| `intelligence_feedback` | Platform owner | Evaluation per model version | Admin | Kept with the model's life. Notes are free text: no personal data asked; 500 chars |
| `intelligence_anomalies` | Security admin | Signals for review | `intelligence.view` / `.review` | Kept (evidence of review) |
| `model_deployments`, `_events` | Platform owner | Deployment state and history | `intelligence.view`; change `intelligence.manage` | Kept (append-only) |
| `ai_usage_events` | Platform owner | Cost, quota, audit of AI calls (no prompt text) | `ai.view` | `ai_usage_retention_days` (90) |
| Prompts | Platform owner | Classifier instruction | Server code only | In git |
| Evaluation datasets | Engineering | Synthetic only (`tests/phase18`) | Repository | In git |

**No prompt or answer text is stored anywhere.** Provider-side retention depends on the provider contract (to be checked when one is chosen).

## Classification

| Class | Examples | Rule |
|---|---|---|
| relationship_financial | Repayment intervals, balance, utilization | Never leaves the shop's scope; never sent to a model provider; never shown across merchants |
| aggregate | Shop activity counts, success rates | Admin-only |
| operational | Logins, sync, support, subscription | Admin-only |

## Privacy controls (§27–§28)

| Control | Where | Evidence |
|---|---|---|
| Only a minimised question may leave KREDI: no digits, phones, emails, references, tokens or **customer names** | `guard.ts` `minimiseForProvider` + `assistant.ts` `stripCustomerNames` (Phase 18) | VERIFIED (Latin and Arabic names) |
| No shop data is ever sent to a model | The adapter receives the question only | VERIFIED (Phase 12) |
| Context isolation: every tool uses the session's shop and the staff role's permission | `tools.ts` | VERIFIED (cross-tenant probes, Phase 12 + 18) |
| Estimators see one relationship (plus the same shop's pooled intervals for the prior) | `repayment.ts`, `evaluation.ts` | By construction |
| No sensitive attribute is used or inferred | Feature list | Review |

## Lineage (§73): example, "behind usual pattern"

```text
ledger_transactions (shop S, account A: repayments, server time)
  → quality gate (reversal pairs excluded; report stored)
  → features repayment_intervals_v1, days_since_last_payment_v1, outstanding_minor_v1
  → rule repayment-pattern/1 (threshold max(7, 1.5 × p75))
  → prediction row (model, version, mode, features, data_through)
  → [only if ACTIVE] merchant insight "N customers are later than usual" (count; list via the carnet)
  → decision: merchant chooses to send a reminder → reminder policy (reminder-policy/1) → notification → audit
  → outcome: repayment within 14 days (recorded on the prediction)
```
