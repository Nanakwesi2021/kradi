# AI incident response (Phase 12 §59)

Owner of AI incidents: the **platform owner** (role `platform_owner`) until a named AI owner exists. Security-type AI incidents are co-owned by a `security_admin`. Incidents are declared in Admin → Incidents (service `api`), like any other incident (docs/INCIDENT_RESPONSE.md).

## First move for every AI incident

Turn the capability off: Admin → Settings → feature flags (`merchant_assistant`, `ai_model_provider`, `smart_reminders`, `automated_reminders`, `anomaly_detection`, `merchant_insights`). Flags are enforced server-side and take effect on the next request. Core credit, payment, offline and notification flows do not depend on them.

| Incident | Detect | Contain | Investigate | Fix |
|---|---|---|---|---|
| Hallucinated financial amount | Merchant report; compare answer to the "See the records" list | `merchant_assistant` off | Answers are keys + DB values; check `ai_usage_events` (intent, tool, engine) | A wrong number is a query bug: add a test reproducing it |
| Unauthorized data retrieval | `authz.denied` spikes, merchant report | Flag off for the shop/platform | Audit log by user; tool permission table | Fix the tool's permission/scope; add a tenant test |
| Prompt injection | `policy_decision` contains `injection_hint` | Usually none needed (tools are code-selected) | Check that no tool outside the intent map ran | Extend parser tests |
| Unsafe action recommendation | Proposal audit `ai.action_proposed` | `ai_allowed_tools` without `propose_payment` | Proposals never execute without Confirm; check the payment audit | Fix the parser rule |
| Model outage | `provider_error` rate in AI usage | None needed: the rule path continues | Provider status page | — |
| Runaway cost | Spend vs `ai_daily_budget_micros` | Lower the budget to 0 or turn `ai_model_provider` off | Usage by shop | Lower `ai_daily_requests_per_shop` |
| Incorrect classification | Merchant feedback, `not_understood` rate | — | Usage by intent | Parser rule + test |
| Privacy leakage | Review of what was sent (only minimised question) | `ai_model_provider` off | `minimiseForProvider` tests | Extend minimisation; notify per legal process |
| Wrong anomaly / alert noise | False-positive rate in Rule feedback | `anomaly_detection` off if needed | Review notes | Threshold change by code review |
| Reminder misfire | Customer complaint, `intelligence.automated_reminder_queued` audit | `automated_reminders` off | Policy facts stored in the audit entry | Fix policy; add test |

## Phase 18 additions

The first move is a flag off, as above. **For predictions, roll back the deployment:** Admin → Intelligence → Models → *Roll back*, or deploy no version. Rollback restores the previous active and shadow versions and is audited.

| Incident | Detect | Contain | Investigate | Fix |
|---|---|---|---|---|
| Incorrect financial answer | Merchant report; the answer's source records differ | `merchant_assistant` off for the shop | `ai_usage_events`: intent, tool, prompt version | A wrong number is a query bug: add a golden case + test |
| Misread question (e.g. negation) | Feedback `incorrect`; golden set | — | Parser rule | New `intent-rules/N`; golden set re-run (the Darija "who hasn't paid" bug, golden/1, was this) |
| Cross-tenant retrieval | Audit / authz denials; merchant report | Assistant off platform-wide (P1) | Tool scoping (`ctx.shop.id`); `tests/phase18` tenant probes | Fix scope; add the probe to the golden safety set |
| Unauthorized tool use | Tool executed that the role lacks | `ai_allowed_tools` without it | `toolsExecuted` vs role permission | Fix the tool's permission |
| Model drift | `intelligence.drift` (PSI ≥ 0.25) | Roll back if ACTIVE | Data quality first, then cohort or season | Re-evaluate; new version |
| Biased output | Fairness report flag that is confirmed after the per-shop review | Roll back / deploy none | MODEL_EVALUATION §5 method | Change features or thresholds in a new version |
| Prediction treated as truth | Any code or screen showing a prediction as a fact | Deploy none | Code review | Fix wording: "estimate", with date and n |
| Data leakage to the provider | Review of the outgoing text (names, digits) | `ai_model_provider` off | `minimiseForProvider`, `stripCustomerNames` tests | Extend minimisation; legal notification process |
| Toxic or inappropriate response | — | — | No model-written text is ever shown (answers are translations + DB values) | n/a by design |

