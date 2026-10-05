# AI architecture (Phase 12)

KREDI's intelligence layer is **deterministic first**. A language model is an optional, flag-controlled classifier; it is never the source of a number, never chooses a tool by name, and never executes anything.

## The chain

```
DATA (ledger, operational tables)
  → VALIDATION (database constraints, zod schemas)
  → DETERMINISTIC RULES (src/server/intelligence/*)
  → INTELLIGENCE (insights, anomalies, churn, clusters, forecasts)
  → RECOMMENDATION (insight, review record, payment proposal)
  → HUMAN CONFIRMATION (merchant confirms; admin reviews)
  → DETERMINISTIC EXECUTION (existing endpoints: payment, reminder, incident, correction)
  → AUDIT (audit_logs, ai_usage_events)
```

There is no path `DATA → AI → financial action`. A source scan test (`tests/phase12/ai-assistant.test.ts › AI isolation`) fails the build if any file under `src/server/intelligence` imports a ledger writer or writes to a money, permission, flag, subscription or status table.

## Modules

| Module | Role | Writes |
|---|---|---|
| `intelligence/insights.ts` | Merchant daily summary, prioritised insights, customer facts | nothing |
| `intelligence/reminders.ts` | Reminder policy engine (manual + automated), recommendations | `reminder_policies`; notifications via the existing outbox; audit |
| `intelligence/anomalies.ts` | 12 rule detectors, review workflow, rule feedback | `intelligence_anomalies`; audit |
| `intelligence/churn.ts` | Explainable churn risk (rules, not a model) | nothing |
| `intelligence/operations.ts` | Error clusters, incident candidates, offline/payment/reconciliation/billing intelligence, MRR forecast, support case assistant | nothing |
| `intelligence/center.ts` | Admin Intelligence Center aggregation | nothing |
| `intelligence/ai/catalog.ts` | Closed lists: tools, stages, models, prices | — |
| `intelligence/ai/provider.ts` | Model adapter abstraction (Anthropic Messages API via fetch) | — |
| `intelligence/ai/guard.ts` | Input cleaning, data minimisation, injection hints | — |
| `intelligence/ai/intent.ts` | Rule parser (EN/FR/AR/Darija) + validated model fallback | — |
| `intelligence/ai/tools.ts` | Permissioned, shop-scoped tools | nothing |
| `intelligence/ai/assistant.ts` | Orchestration, quota, budget, usage log, proposal audit | `ai_usage_events`; audit |
| `intelligence/ai/usage.ts` | Cost/usage monitoring, retention purge | deletes old `ai_usage_events` |

## Provider abstraction (§35)

`ModelAdapter { provider, model, complete({system, user, maxTokens, timeoutMs}) }`. `getModelAdapter(model)` returns the Anthropic adapter when `ANTHROPIC_API_KEY` is set, otherwise `null` = **NOT CONFIGURED**. Adding a provider means adding an adapter class; nothing else changes. Tests inject a fake adapter with `setModelAdapterForTests`.

Status today: **no provider is configured** in any environment. Every assistant answer in tests, QA and the performance run came from the rule path.

## Where a model may be used

Only one place: `askAssistant`, when the rule parser returns `unknown`, the `ai_model_provider` flag is on, a provider is configured, and today's estimated spend is under `ai_daily_budget_micros`. The model receives the minimised question only (see AI_DATA_POLICY.md) and must answer one JSON object matching `ModelIntentSchema` (read intents only, strict keys). Anything else is discarded and the request is answered as "not understood".

## Failure handling (§37)

| Failure | Effect |
|---|---|
| Provider down / timeout (4 s) | Logged (`ai.model_failed`, no text), recorded as `provider_error`, rule answer only |
| Malformed or unexpected model output | `rejected_output`, rule answer only |
| Budget exhausted | Provider not called |
| Quota per shop exhausted | `quota_exceeded`, nothing else runs |
| Insights query fails | Home page renders the classic dashboard (`.catch(() => null)`) |
| Phase 12 tables missing (old dev DB) | Same: home renders, `/api/m/insights` returns INTERNAL; verified on the long-running dev server |
| Any intelligence step in the scheduler fails | Other steps still run (`/api/internal/intelligence`) |

Financial operations, offline sync, payment verification and notifications have no dependency on any intelligence module.
