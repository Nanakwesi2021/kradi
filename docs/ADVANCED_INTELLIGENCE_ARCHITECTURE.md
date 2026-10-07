# Advanced intelligence architecture (Phase 18 §2, §4, §30–§31, §43–§44, §49–§51, §77)

## Layers

```text
AUTHORITATIVE FINANCIAL SYSTEM   ledger · verified payments · refunds · settlements · reconciliation · subscriptions
        ↓ (read only)
DATA QUALITY GATE                features.ts shopHistories(): reversal pairs, future rows, device time, cross-tenant
        ↓
FEATURES (versioned)             features.ts FEATURES: name_vN, source, window, scope, privacy class
        ↓
DETERMINISTIC RULES              anomaly-rules · churn-rules · merchant-health · repayment-pattern · recon-priority · reminder-policy · insights
        ↓
STATISTICAL ESTIMATORS           payment-delay (empirical / Kaplan–Meier) · revenue-forecast (OLS)
        ↓
INSIGHT + EXPLANATION            facts, signals, version, generated-at, data-through, sample size
        ↓
RECOMMENDATION                   "consider a reminder", work-queue order, candidate matches, payment PROPOSAL
        ↓
HUMAN / AUTHORISED CONFIRMATION  merchant taps Confirm · finance admin investigates/resolves · four-eyes
        ↓
EXISTING DETERMINISTIC SERVICE   recordPayment · queueReminder · moveException · decideWaiver …
        ↓
AUDIT                            audit_logs · ai_usage_events · model_deployment_events · intelligence_feedback
```

**There is no `AI → database` edge for financial data.** The model provider is reached only through `ModelAdapter.complete(text) → text`. That adapter has no database handle, no tools and no session. Its output is a JSON intent, validated against a closed schema.

## Where each piece lives

| Concern | Code |
|---|---|
| Registry, lifecycle, deployment, shadow, rollback | `intelligence/registry.ts`, tables `model_deployments`, `model_deployment_events` |
| Features and data quality | `intelligence/features.ts` |
| Merchant health | `intelligence/health.ts` |
| Repayment pattern, payment delay | `intelligence/repayment.ts` (pure) |
| Predictions, outcomes, evaluation, drift, fairness | `intelligence/evaluation.ts`, table `intelligence_predictions` |
| Feedback | `intelligence/feedback.ts`, table `intelligence_feedback` |
| Reconciliation assistance | `finance/assist.ts` (read-only) |
| Assistant (intent, tools, guard, provider, prompts) | `intelligence/ai/*` |
| Anomaly / risk signals | `intelligence/anomalies.ts` (Phase 12/17) |

## Data pipeline (§50–§51)

- **Daily snapshot** (intelligence job, idempotent per model, version, subject and day):
  - health for every shop;
  - repayment pattern and delay estimates for every account with a balance;
  - both the active and the shadow version.
- **Outcomes:** one set-based `UPDATE` per subject type once the horizon has passed (14 days for customers, 30 days for shops).
- **Drift:** last 7 days vs the 28 before.
- **Retention:** `intelligence_prediction_retention_days` (365).
- **Isolation:**
  - Models read features computed by the gate, never arbitrary tables.
  - At pilot scale this runs on the primary database, in the job, off the request path.
  - MEASURED on synthetic data: 26 daily snapshots for 340 accounts in 9.4 s; outcomes for 16,368 predictions in 7.8 s (PGlite).
  - A read replica or warehouse is not justified yet (CAPACITY_PLAN.md). The trigger to add one is snapshot duration above 10 minutes, or measurable p95 impact on money routes.

## Freshness (§40)

Every intelligence output carries its model or rule version and either `generatedAt` and `dataThrough` (health, recon queue) or the stored prediction's `generated_at` and `data_through`.
- Merchant insights are computed on read (always current).
- Predictions are daily. Nothing presents a stored prediction as current without its date.

## Cache (§41)

No intelligence result is cached as truth. The Phase 16 cache policy forbids caching balances. Insights and assistant answers are computed per request from the ledger. Predictions are dated records, not a cache.

## Events (§49)

Intelligence results are **not** published to the domain-event outbox (`domain_events`). This is a deliberate decision: an outbox event invites consumers to act automatically, and nothing may act automatically on a prediction or signal. The records themselves are the event log:

| Event (§49) | Record |
|---|---|
| InsightGenerated | computed on read; feedback in `intelligence_feedback` |
| AnomalyDetected / RiskSignalCreated | `intelligence_anomalies` (deduplicated, versioned, tenant-scoped) |
| ModelPredictionCreated | `intelligence_predictions` (idempotent unique key, versioned, tenant-scoped, immutable except outcome) |
| RecommendationGenerated / ReconciliationSuggestionCreated | returned by `reconciliationAssist`; the view is audited (`intelligence.reconciliation_assist_viewed`) |
| Model deployment changed | `model_deployment_events` (append-only) + audit |

## Safety limits (§43–§46)

| Limit | Where | Default |
|---|---|---|
| Question size | `MAX_QUESTION_CHARS` | 300 chars |
| Output tokens | classifier call | 60 |
| Timeout | `MODEL_TIMEOUT_MS` | 4 s, plus circuit breaker `ai:<provider>` |
| Requests | `ai_daily_requests_per_shop` | per shop per day |
| Cost | `ai_daily_budget_micros` | platform per day; over budget → rules only |
| Provider fallback | rules path | always; the model is only a fallback classifier |
| Per-organization quota | — | **Not built** (P3, Phase 19) |

**AI failure:** credit, payment, ledger, billing, reconciliation and dashboards do not call the AI layer. VERIFIED by `tests/phase18/intelligence.test.ts` (provider outage: credit and payment succeed; the assistant answers from rules).
