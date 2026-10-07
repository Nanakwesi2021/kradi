# Model cards (Phase 18 §74)

Generated from the registry (`src/server/intelligence/registry.ts`, the source of truth) on 2026-10-06. Evaluation numbers: MODEL_EVALUATION.md. Deployment state: Admin → Intelligence → Models.

## `assistant-intent-rules`

| Field | Value |
|---|---|
| Type | rules |
| Owner | platform_owner |
| Audience | merchant |
| High impact | no |
| Versions | `intent-rules/1` **RETIRED**: EN/FR/AR/Darija regex parser. Golden set golden/1: 0.935 (43/46). Replaced in code by v2; rollback = revert the Phase 18 intent.ts change<br>`intent-rules/2` **ACTIVE**: v1 + negation ('who hasn't paid' → outstanding), 'credit did I give', French accent boundary, 'how much money' → clarify |
| Default deployment | active `intent-rules/2` · shadow — |
| Purpose | Map a merchant's question to one of a closed list of read intents or a payment proposal. |
| Scope | Merchant assistant, one shop, the asking staff member's permissions. |
| Inputs | question text (≤ 300 chars, cleaned) |
| Outputs | intent (closed set); period; how-to topic; amount + customer words (proposal only) |
| Limitations | Unrecognised phrasing returns 'not understood' (never a guess); Darija coverage is partial |
| Known biases | Accuracy differs by language: measured per language in MODEL_EVALUATION.md (golden set) |
| Data period | Hand-written; golden set 2026-10 |
| Evaluation | tests/phase18/golden.test.ts → docs/perf/phase18-golden.json |

## `assistant-intent-classifier`

| Field | Value |
|---|---|
| Type | llm_prompt |
| Owner | platform_owner |
| Audience | merchant |
| High impact | no |
| Versions | `classifier-prompt/1` **EXPERIMENTAL**: Fallback classifier; not evaluated on a real provider (hash `B0dE4mwiEAZ9tkkp`) |
| Default deployment | active — · shadow — |
| Purpose | Classify a question the rules did not understand into one READ intent (never an action, amount or name). |
| Scope | Only when `ai_model_provider` is on, a provider is configured and the budget allows. |
| Inputs | minimised question: no digits, phones, emails, references, tokens or customer names |
| Outputs | intent JSON validated against a strict schema; anything else is rejected |
| Limitations | NOT EVALUATED on a real provider (none configured); Model choice is a setting |
| Known biases | Unknown until evaluated per language |
| Data period | n/a |
| Evaluation | Required before use: labelled set ≥ 300 questions per language (AI_GOVERNANCE.md) |

## `anomaly-rules`

| Field | Value |
|---|---|
| Type | rules |
| Owner | security_admin |
| Audience | admin |
| High impact | yes |
| Versions | `anomaly-rules/1` **ACTIVE**: 18 SQL detectors with written thresholds |
| Default deployment | active `anomaly-rules/1` · shadow — |
| Purpose | Signals for people to review: transaction, security, operations, payments, reconciliation. |
| Scope | Platform; findings scoped to a shop where relevant. |
| Inputs | ledger, OTP, sign-ups, admin denials, webhooks, payments, notifications, sync, refunds, adjustments |
| Outputs | review record: what, why, evidence, next step, severity |
| Limitations | Precision only measurable from human reviews (≥ 10 per rule) |
| Known biases | Volume thresholds fire more on busy shops; see FRAUD_SIGNAL_ENGINE.md |
| Data period | Rolling windows (1 h – 90 days) |
| Evaluation | Rule tests; review outcomes (ruleFeedback) |

## `churn-rules`

| Field | Value |
|---|---|
| Type | rules |
| Owner | platform_owner |
| Audience | admin |
| High impact | no |
| Versions | `churn-rules/1` **ACTIVE**: 8 written signals → LOW/MEDIUM/HIGH |
| Default deployment | active `churn-rules/1` · shadow — |
| Purpose | Which merchants may become inactive, with the reasons, for a person to decide on outreach. |
| Scope | Admin only. |
| Inputs | activity trend, last login, customers, support, sync refusals, subscription, failed messages |
| Outputs | LOW / MEDIUM / HIGH + reasons + recommendations |
| Limitations | No labelled churn outcomes exist: not a trained model, no accuracy claim |
| Known biases | New merchants have little history and can read as 'onboarding incomplete' |
| Data period | 7–30 day windows |
| Evaluation | Rule tests; outcome tracking via merchant-health predictions |

## `merchant-health`

| Field | Value |
|---|---|
| Type | rules |
| Owner | platform_owner |
| Audience | admin |
| High impact | no |
| Versions | `merchant-health/1` **ACTIVE**: Feature-based states HEALTHY/STABLE/AT_RISK/DORMANT |
| Default deployment | active `merchant-health/1` · shadow — |
| Purpose | Operational health of a shop for the KREDI success team. Not a credit, eligibility or customer score. |
| Scope | Admin only; one shop. |
| Inputs | shop features v1 (activity, customers, logins, sync, support, subscription, digital payments) |
| Outputs | HEALTHY / STABLE / AT_RISK / DORMANT + the signals that decided it |
| Limitations | Thresholds are judgement, not fitted; Seasonal shops read as declining in their low season |
| Known biases | Small shops have fewer transactions: absolute thresholds are avoided; changes are relative |
| Data period | 7, 14 and 30 day windows |
| Evaluation | Outcome = still active 30 days later (stored predictions); fairness by language and size |

## `repayment-pattern`

| Field | Value |
|---|---|
| Type | statistical |
| Owner | platform_owner |
| Audience | merchant |
| High impact | no |
| Versions | `repayment-pattern/1` **SHADOW**: Customer's own repayment intervals; 'behind usual pattern' when the gap exceeds 1.5 × the 75th percentile |
| Default deployment | active — · shadow `repayment-pattern/1` |
| Purpose | Tell a merchant which customers are later than their own usual repayment rhythm. |
| Scope | One merchant–customer relationship. Never compared across merchants; never shown to the customer. |
| Inputs | customer features v1: repayment intervals, days since last payment, outstanding balance |
| Outputs | within pattern / behind pattern / insufficient history, with the facts |
| Limitations | Needs ≥ 3 past payments; Server time only (device time is untrusted) |
| Known biases | Customers who pay in cash irregularly by habit look 'behind' more often |
| Data period | 365 days of the relationship |
| Evaluation | Shadow first; outcome = payment within 14 days |

## `payment-delay`

| Field | Value |
|---|---|
| Type | statistical |
| Owner | platform_owner |
| Audience | merchant |
| High impact | no |
| Versions | `payment-delay/1` **SHADOW**: Empirical conditional survival on the customer's own intervals (≥ 3 comparable intervals)<br>`payment-delay/2` **RETIRED**: v1 shrunk toward the shop's pooled COMPLETED intervals (k = 5). Retired after shadow evaluation: right-censoring bias, under-predicts delay (MODEL_EVALUATION.md)<br>`payment-delay/3` **SHADOW**: v2 with a Kaplan–Meier shop prior that counts open gaps of customers who still owe (censoring-aware) |
| Default deployment | active — · shadow `payment-delay/3` |
| Purpose | Estimate the probability that no repayment arrives in the next 14 days, from the relationship's own history. |
| Scope | One merchant–customer relationship. Internal until promoted; never a credit score; never decides anything. |
| Inputs | the customer's repayment intervals; days since last payment; (v3) the shop's completed intervals and open gaps (Kaplan–Meier) |
| Outputs | probability, sample size n, 90% Wilson interval, expected further delay range (days) |
| Limitations | Says nothing about why; Ignores amounts; Unstable with < 5 intervals (v1 refuses; v3 leans on the shop) |
| Known biases | Shops with seasonal customers inflate the probability in low season |
| Data period | 365 days |
| Evaluation | Backtest (Brier, calibration, AUC, precision/recall at 0.5) on synthetic data; outcomes recorded in shadow |

## `reconciliation-priority`

| Field | Value |
|---|---|
| Type | rules |
| Owner | finance_admin |
| Audience | finance |
| High impact | yes |
| Versions | `recon-priority/1` **ACTIVE**: Severity, amount, age, repetition → CRITICAL/HIGH/MEDIUM/LOW; grouping; match suggestions |
| Default deployment | active `recon-priority/1` · shadow — |
| Purpose | Order the finance team's reconciliation work and suggest candidates to look at. |
| Scope | Finance admins; Phase 17 exceptions (flag-gated). |
| Inputs | reconciliation exceptions; payment attempts (for match candidates) |
| Outputs | priority + score breakdown; groups; candidate matches (never applied) |
| Limitations | Suggestions are by amount and time only, hence never applied automatically |
| Known biases | Large amounts rank first: a small systematic error can wait longer |
| Data period | Open exceptions |
| Evaluation | Rule tests; feedback on suggestions |

## `reminder-policy`

| Field | Value |
|---|---|
| Type | rules |
| Owner | platform_owner |
| Audience | merchant |
| High impact | no |
| Versions | `reminder-policy/1` **ACTIVE**: Cooldown, cap, quiet hours, consent |
| Default deployment | active `reminder-policy/1` · shadow — |
| Purpose | Decide whether a reminder may be sent now. The only gate for manual and automated reminders. |
| Scope | One shop and customer. |
| Inputs | notification history, consent, shop policy, local time |
| Outputs | allowed / blocked with reason, suggested time |
| Limitations | Does not optimise for engagement by design |
| Known biases | None identified |
| Data period | 30 days |
| Evaluation | Unit tests (pure decision) |

## `insights`

| Field | Value |
|---|---|
| Type | rules |
| Owner | platform_owner |
| Audience | merchant |
| High impact | no |
| Versions | `insights/1` **ACTIVE**: Deterministic facts, prioritised |
| Default deployment | active `insights/1` · shadow — |
| Purpose | The few facts worth the merchant's attention today. |
| Scope | One shop. |
| Inputs | disputes, sync, anomalies, overdue (shop rule), failed messages, activity trend |
| Outputs | insight kind + exact facts + link |
| Limitations | Facts only; no prediction |
| Known biases | None identified |
| Data period | 1–7 days |
| Evaluation | Unit tests |

## `revenue-forecast`

| Field | Value |
|---|---|
| Type | statistical |
| Owner | platform_owner |
| Audience | admin |
| High impact | no |
| Versions | `forecast-ols/1` **ACTIVE**: OLS trend on ≥ 3 months of subscription revenue |
| Default deployment | active `forecast-ols/1` · shadow — |
| Purpose | Indicative next-month platform revenue for planning. |
| Scope | Admin only. |
| Inputs | monthly subscription revenue |
| Outputs | next-month value or INSUFFICIENT_DATA |
| Limitations | Accuracy NOT MEASURED: no billing history |
| Known biases | n/a |
| Data period | ≥ 3 months |
| Evaluation | Exactness on synthetic data |
