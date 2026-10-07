# Phase 18: intelligence audit

**Date:** 2026-10-06. **Scope:** the repository at `398da93` (Phase 17).

This audit reads the code. It does not rely on the earlier phase reports. The findings decide what Phase 18 builds; where something already works, it is kept.

## 1. What exists

| Capability | Code | Kind | Version | State |
|---|---|---|---|---|
| Merchant assistant | `intelligence/ai/assistant.ts`, `intent.ts`, `tools.ts`, `guard.ts` | Rule-based intent parser (EN/FR/AR/Darija) + optional model **classifier** fallback; 7 tools chosen by code; answers = translation key + DB values + sources | Parser in code; model by setting | Built. Model path **off**: no provider key, `ai_model_provider` off |
| AI provider abstraction | `ai/provider.ts` | `ModelAdapter` (text → text, no tools, no DB); Anthropic adapter via fetch; circuit breaker; 4 s timeout | — | Built, NOT CONFIGURED |
| AI usage / cost | `ai/usage.ts`, `ai_usage_events` | Per call: feature, intent, provider, model, status, policy decision, tools, tokens, latency, estimated cost. **No prompt or answer text** | — | Built |
| AI limits | settings | Per-shop daily requests, platform daily budget (micro-USD), tool allow-list, logging level, retention | — | Built |
| Merchant insights + daily summary | `intelligence/insights.ts` | Deterministic facts (disputes, sync, overdue by shop rule, failed messages, activity trend) | `insights/1` | Built |
| Customer facts | `insights.ts` `customerFacts` | Balance, last payment, activity, reminder eligibility. No score | — | Built |
| Reminder policy + automation | `intelligence/reminders.ts` | Deterministic policy (cooldown, 30-day cap, quiet hours, consent, min days since payment); DB-checked ceilings | `reminder-policy/1` | Built |
| Churn | `intelligence/churn.ts` | 8 written rules → LOW/MEDIUM/HIGH with reasons and recommendations | `churn-rules/1` | Built. Not stored: every read recomputes |
| Anomaly / risk signals | `intelligence/anomalies.ts` | 18 SQL rules (transaction, security, operations, payments, reconciliation) → review records (open → confirmed/dismissed/false_positive/escalated/resolved) with what/why/evidence/next step; rule feedback stats | `anomaly-rules/1` | Built |
| Operations intelligence | `intelligence/operations.ts` | Error clusters, incident candidates, OLS revenue forecast (≥ 3 months) | in code | Built |
| Intelligence Center | `intelligence/center.ts`, `/admin/intelligence` | Sections loaded by role | — | Built |
| Phase 17 reconciliation | `finance/reconciliation.ts`, `exceptions.ts` | Deterministic matching; exceptions with severity; four-eyes waivers | — | Built, flag-gated |
| Integrity monitor | `integrity/checks.ts` | 16 set-based invariant checks, never repairs | — | Built |

**Safety properties already in place (VERIFIED by Phase 12/17 tests):**
- No AI tool writes. `propose_payment` returns a proposal; the existing payment endpoint executes it after the merchant confirms.
- Tools run with the session's shop and the staff role's permission. The question never supplies a shop or account id.
- The model only ever chooses among read intents. Its output is schema-validated; actions, amounts and ids are rejected.
- Text sent to a provider has digits, phones, emails, references and tokens removed.
- An AI outage falls back to the rules. No credit, payment, ledger, billing or reconciliation path calls the AI layer.

## 2. Findings

| # | Finding | Evidence | Severity | Phase 18 action |
|---|---|---|---|---|
| A1 | **Customer names can reach the model provider.** When the rules do not understand a question, the minimised text is sent to the classifier. `minimiseForProvider` removes digits, phones, emails and tokens, but not names ("why is Fatima Zahra late"). Names are personal data and unnecessary for intent classification | `ai/guard.ts`, `assistant.ts` | **P2 (privacy)**. Off in practice: no provider is configured | Remove the shop's customer-name tokens before sending; test |
| A2 | **The classifier prompt is not versioned.** `ai_usage_events` records the model but not which prompt produced an intent. A prompt change would be untraceable | `intent.ts` `CLASSIFIER_SYSTEM` | P2 | Prompt version + content hash in a registry; stored on every usage row; a test fails if the prompt changes without a new version |
| A3 | **No model registry, lifecycle, rollback or shadow mode.** Versions are constants in code; "rollback" means a code deploy | all modules | P2 | Registry with lifecycle (EXPERIMENTAL → … → RETIRED); DB deployment state per model (active + shadow version), audited, with rollback |
| A4 | **No stored predictions or outcomes**, so nothing can be evaluated or monitored for drift after deployment. Churn recomputes on read; insights are not kept | `churn.ts`, `insights.ts` | P2 | `intelligence_predictions` (inputs snapshot, feature versions, output, generated-at, data-through, outcome) |
| A5 | **No feature layer.** Each module recomputes its own windows (activity in churn, trend in insights) with slightly different definitions; nothing is versioned | `churn.ts`, `insights.ts` | P3 | Versioned feature definitions (`name_vN`) with source, window, scope, privacy class, quality gate |
| A6 | **"Overdue" is shop-wide only** (`overdue_after_days`). A customer who always pays every 45 days is "overdue" at 31; one who pays weekly and stopped 3 weeks ago is not flagged | `insights.ts` | P3 | Repayment-pattern engine: overdue **relative to the customer's own history** |
| A7 | **No merchant health state** (HEALTHY/STABLE/AT_RISK/DORMANT). Churn gives risk only, with no positive state | `churn.ts` | P3 | Merchant health engine (operational, admin-only) |
| A8 | **Reconciliation exceptions are ordered by severity then time only.** Amount, age and repetition are ignored; nothing groups or suggests matches | `finance/exceptions.ts` | P3 | Deterministic priority score, grouping, match suggestions (read-only) |
| A9 | **Ambiguous money questions are not clarified.** "How much money do I have?" falls to `not_understood` (safe, but unhelpful) | `intent.ts` | P3 | `money_ambiguous` intent → clarify with options (outstanding vs collected); never guesses |
| A10 | The anomaly baseline for `large_transaction` includes reversed rows | `anomalies.ts` | P3 (the median is robust; a reversed outlier cannot move it materially) | Documented; no change |
| A11 | No **customer** assistant. The portal shows balance and history deterministically | `app/c/*` | — | **Not built, by decision.** It adds risk without need: the portal already answers balance, history and receipts from the ledger |
| A12 | The AI quota is per shop. An organization with many shops gets N × the quota | settings | P3 | Platform budget caps total spend. Per-organization quota documented as Phase 19 |
| A13 | No golden evaluation set: parser tests are examples, not a measured accuracy | `tests/phase12` | P2 | Labelled set (EN/FR/AR/Darija + injection + tenant probes) with measured accuracy per language |
| A14 | Model evaluation, drift and fairness: none measurable today. No production data, no stored outputs | — | P2 | Evaluation harness (backtest), PSI drift, fairness report; run on **synthetic** data and labelled as such |

## 3. Duplicate or overlapping systems

| Overlap | Resolution |
|---|---|
| Churn activity window vs insights activity trend vs operations clusters | Phase 18 features are the shared definitions for new code. Old modules keep their tested behaviour (changing them would change outputs without a version bump) |
| Phase 5 payment reconciliation findings, Phase 17 exceptions, anomaly `reconciliation_*` rule | Documented in FINANCIAL_SOURCE_OF_TRUTH.md. The Phase 18 assistant reads Phase 17 exceptions only |

## 4. Unsafe AI actions

**None found.** No code path lets a model write to the database, choose a tool by name, produce a number shown as fact, or execute an action. Phase 18 tests restate this against new phrasing (change balance, approve refund, change limit or fee, mark paid, cross-tenant).

## 5. Data quality issues relevant to intelligence

- Reversals are rows (immutable ledger). Any feature that sums ledger rows must exclude reversed rows **and** reversal rows. Phase 12 tools do this; Phase 18 features do it centrally.
- Offline rows carry `client_recorded_at` (device time) and `occurred_at` / `created_at` (server). Intervals must use server time; device time is untrusted.
- MAD only is enforced by DB checks, so currency cannot be invalid.
- Cross-tenant contamination: every feature query is keyed by `shop_id`. Asserted by tests.

## 6. Performance and observability

- All intelligence reads hit the transactional database. At pilot scale this is measured acceptable (Phase 12 perf test; Phase 16 PG load). A feature snapshot job (daily, batched per shop) keeps predictions off the request path.
- Observability: `ai_usage_events` and anomaly runs in `job_runs`. Missing before this phase: prediction volume, drift and model state. Added.
