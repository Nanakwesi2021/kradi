# Phase 12 — Intelligence Readiness Report

Date: 2026-10-05 · Version 0.12.0 · Branch state: uncommitted on top of `298a4c3` (Phase 7) plus Antigravity's uncommitted Phases 8, 9, 11 work.

## Executive status

**READY — for deterministic intelligence and a controlled (flag-gated) pilot of the rules-based merchant assistant.**
**NOT READY — for enabling an external model provider** (none configured; classifier not evaluated on real questions).

| Area | Status |
|---|---|
| Merchant insights, daily summary, customer facts | READY (default on) |
| Reminder policy (manual + automated) | READY; automation off by default, opt-in per shop |
| Anomaly detection + human review | READY (rules `anomaly-rules/1`); precision NOT MEASURED (no pilot reviews yet) |
| Churn intelligence | READY as explainable rules; statistical model NOT DEPLOYED (no labelled data) |
| Forecasting | READY (returns INSUFFICIENT_DATA until 3 months of paying subscriptions exist — today: none) |
| Support / incident / offline / payment / reconciliation / billing intelligence | READY (read-only, suggestions only) |
| Merchant assistant | READY for controlled rollout on the rule engine (flag `merchant_assistant`, default off) |
| Model provider path | NOT READY: NOT CONFIGURED, NOT EVALUATED (validation, minimisation, budget and failure handling are implemented and tested with a fake adapter) |

**GO / NO-GO (§68): GO**, conditional on keeping `ai_model_provider` off until docs/AI_EVALUATION.md's steps are done. None of the §68 stop conditions is present (evidence below).

## Audit before implementation (§2)

Verified in the repository, not taken from earlier reports.

| Item | Finding |
|---|---|
| Phases 1–7 | Present; their tests pass (full-suite run below). |
| Phase 8 (hardening) | Code + docs present (uncommitted). Tests present; **they timed out intermittently** (DB created inside test bodies) → fixed. |
| Phase 9 (pilot) | Present (cohorts, feedback, data quality, funnel). Same flaky-test pattern → fixed. |
| Phase 10 (commercial) | **Not implemented.** Only `subscription_plans` and `merchant_subscriptions` tables (in migration 0011). No billing flow, invoice, enforcement or entitlement code, no tests, no report. The roadmap claimed it was done → corrected. |
| Phase 11 (growth) | Present; same flaky-test pattern → fixed. |
| Phase 12 groundwork by Antigravity | Migration `0012_phase12_intelligence.sql` (anomalies, reminder policies, AI usage), 6 Phase 12 flags, `intelligence/reminders.ts`. Reviewed and kept; recommendation filter and audit gaps fixed. |
| Authentication / authorization | Session → actor; merchant context from staff membership; admin RBAC with step-up; unchanged. |
| Tenant isolation | Shop id always from the session; tested again for the assistant. |
| Database / migrations | 13 migrations, journal consistent. **`scripts/migrate.ts` referenced by `db/client.ts` and README does not exist** (P1, pre-existing). |
| Background jobs | Cron-style internal routes (`/api/internal/notifications`, now `/api/internal/intelligence`). |
| Deployment | No Dockerfile / CI / hosting config in the repository: NOT CONFIGURED. |
| Version | `package.json` was still 0.7.0 after Phases 8–11 → 0.12.0. |

## Intelligence

- **Merchant insights** — `src/server/intelligence/insights.ts`; home panel `src/features/intelligence/InsightsPanel.tsx`. Max visible configurable (`insights_max_visible`). Browser QA: figures equal the ledger (900.00 credit, 40.00 collected, 860.00 outstanding; after a confirmed assistant payment 140.00 / 760.00).
- **Customer insights** — factual block on the customer page; no score field exists anywhere.
- **Anomaly detection** — 12 rules, severities informational→critical, what/why/evidence/next step, dedupe, review workflow, rule feedback. Browser QA: an OTP-failure alert was produced from real wrong-code attempts, displayed with masked phone, reviewed as false positive, audited.
- **Churn** — 8 explainable reasons, LOW/MEDIUM/HIGH, recommendations, version `churn-rules/1`.
- **Forecasting** — ACTUAL vs FORECAST separated, method, data period, forecast period, ±2σ uncertainty, assumptions; INSUFFICIENT_DATA below 3 months.
- **Support intelligence** — redacted summary, multilingual keyword classification, duplicates, related records and incidents, next step; never closes or changes a case.

## Automation

- **Reminders** — one deterministic policy (`reminder-policy/1`) for manual and automated reminders: cooldown (≥ 24 h), 30-day maximum (≤ 6), quiet hours (shop time zone), opt-out, shop rule, minimum days after a payment; DB CHECK on bounds; account row lock against double taps.
- **Notifications** — automation queues through the existing outbox; delivery, bounded retries and receipts are unchanged; re-runs send nothing twice (tested).
- **Workflows** — `POST /api/internal/intelligence` (anomalies → reminders → AI usage retention), steps isolated.

## AI

- **Assistant** — `/m/assistant`; questions of §30 in EN/FR/AR/Darija; answers are translation keys + exact DB values with links to the records; payment proposals confirmed by the merchant and executed by `POST /api/accounts/:id/payment`.
- **Tools / permissions** — 7 tools, each with its own staff permission; admin allow-list `ai_allowed_tools`; see docs/AI_TOOL_PERMISSIONS.md.
- **Model / provider** — `ModelAdapter` abstraction; Anthropic adapter via `fetch`; **NOT CONFIGURED** (no `ANTHROPIC_API_KEY`), `ai_model_provider` flag off.
- **Cost** — per-shop daily quota, platform daily budget (estimated micro-USD), 4 s timeout, 60 output tokens; usage/cost dashboard in the Intelligence Center. Measured cost today: 0 (rule path only).

## Security

| Check | Result | Evidence |
|---|---|---|
| Prompt injection (question) | Ignored; no tool outside the intent map runs | `ai-assistant.test.ts › prompt injection` |
| Prompt injection (customer name) | Shown as data; tools unchanged; money fingerprint unchanged | same |
| Model output manipulation | Rejected (strict schema; actions/amounts/ids refused) | `› model output is validated`, `› model fallback` |
| Authorization | Staff denied weekly totals via assistant; denial audited | `› permissions` |
| Cross-tenant retrieval | Other shop's customer not found; ids in question ignored | `› tenant isolation` |
| Tool abuse / privilege escalation | Allow-list + per-tool permission; suspended shop gets no proposal | `› quota, tool allow-list…`, `› AI action` |
| Sensitive data leakage | Provider receives no digits / names; usage log has no text; anomalies mask phones | `› model fallback`, `intelligence.test.ts › detects bursts…` |
| Admin RBAC | analytics/support admins refused; analytics refused review | `intelligence.test.ts › intelligence center`, `› human review` |

## Financial integrity

- **Ledger regression** — full suite (Phase 3 financial tests, Phase 8 invariants, reconciliation, concurrency, idempotency) passes: see Evidence.
- **AI isolation** — source scan: no intelligence file imports a ledger writer or writes to `ledger_transactions`, `customer_accounts`, `payments`, `merchants`, `shops`, `staff_members`, `platform_admins`, `feature_flag_states`, `merchant_subscriptions`, `cash_sales`, `payment_refunds`; the only tables written are `intelligence_anomalies`, `reminder_policies`, `ai_usage_events` (+ outbox and audit through their services). Money fingerprint (Σ balances, Σ effects, row count) unchanged across anomaly detection, review, reminders, assistant questions and proposals.

## Privacy

- **Data minimisation** — only a minimised question may leave KREDI; no shop data is ever sent (docs/AI_DATA_POLICY.md).
- **Provider handling** — none configured; retention of usage metadata 90 days (setting); no prompt text stored.

## Performance (docs/perf/phase12-intelligence.json, PGlite in-process, 1 000 customers / 10 000 ledger rows)

| Operation | Median | Max |
|---|---|---|
| Merchant insights | 49.3 ms | 50.2 ms |
| Daily summary | 32.6 ms | 36.8 ms |
| Assistant "collected today" (≈5 000 rows today) | 109.9 ms | 137.2 ms |
| Assistant "who owes" | 17.2 ms | 18.8 ms |
| Assistant payment proposal | 8.4 ms | 10.6 ms |
| Anomaly detection (all 12 rules) | 33.0 ms | 38.0 ms |
| Churn, all shops | 24.6 ms | 25.7 ms |
| Automated reminders run (20 queued, per-account locks) | 423.8 ms | — |
| Payment, AI inactive | 20.6 ms | 26.5 ms |
| Payment, AI features active | 18.7 ms | 25.0 ms |

AI latency does not touch the payment path (same code; within noise). Model latency and cost per request: **NOT MEASURED** (no provider).

## Localization

- **English / French / Arabic** — ~200 new keys per language (`intel.*`, `assistant.*`, `adminIntel.*`); dictionaries type-checked against English; i18n test passes.
- **RTL** — browser QA: merchant home + assistant in Arabic (RTL, Western digits, `درهم`), admin Intelligence Center in Arabic (`dir=rtl`).
- **Terminology** — credit = crédit = كريدي, payment = paiement = خلاص, reminder = rappel = تذكير, outstanding = solde à payer = باقي عليه — same as UI and SMS templates.
- Anomaly explanations are stored in English (notice shown in FR/AR) — P2.

## Findings

**P0** — none.

**P1**
1. *(Fixed)* 12 intermittent test failures in Phases 8, 9, 11 (DB creation inside test bodies) → moved to hooks.
2. *(Fixed, documentation)* Roadmap claimed Phase 10 complete; billing/entitlements are not implemented. **Open product gap**: Phase 10 itself.
3. *(Open, pre-existing)* `scripts/migrate.ts` (the reviewed migration runner for staging/production) does not exist; migration 0012 cannot be applied to a Postgres deployment by the documented path.
4. *(Open, operational)* A dev server started before migration 0012 keeps serving without the Phase 12 tables until restarted (seen on :3000). The home page degrades gracefully; `/api/m/insights` returns INTERNAL. Restart the dev server.

**P2**
1. Anomaly / forecast explanation texts are English-only in the database.
2. New French and Arabic strings need native-speaker review (Q-04).
3. Offline behaviour of the insights panel and assistant verified by code path only, not in a browser (NOT EXECUTED: the in-app browser cannot toggle the network).
4. Model classifier evaluation NOT EXECUTED (no provider, no labelled set).
5. API 5xx clustering uses the in-process window only (no persistent error store).
6. Manual reminders are now refused during quiet hours (21:00–09:00 by default); intended, but a behaviour change merchants will notice.

**P3**
1. A few admin table headers are fixed English words ("Device", "App", "Month", "MRR").
2. Quota counts refused requests too (conservative).

## Evidence

| Gate | Result |
|---|---|
| TypeScript (`tsc --noEmit`) | **Pass** (exit 0) |
| ESLint (`eslint .`) | **Pass** (0 problems) |
| Unit + integration + E2E (`vitest run`) | **Pass**: 39 files, 336 passed, 9 skipped (PERF=1-gated scale tests) |
| Build (`next build`) | **Pass** — all routes compiled incl. `/m/assistant`, `/m/more/reminders`, `/admin/intelligence`, `/api/m/*`, `/api/admin/intelligence/*`, `/api/internal/intelligence` |
| Phase 12 tests | `tests/phase12/intelligence.test.ts` (16), `tests/phase12/ai-assistant.test.ts` (14), `tests/phase12/perf.test.ts` (PERF=1) |
| Financial regression | `tests/financial/*`, `tests/phase8/financial-invariants.test.ts`, `tests/security/*` in the full run |
| Browser QA (isolated copy, fresh DB, port 3100) | Home insights (EN, mobile); assistant question + payment proposal → confirm → one `merchant_app` payment 100.00 MAD + receipt link; Arabic home and assistant (RTL); admin Intelligence Center (EN desktop, AR RTL); anomaly review → `false_positive` + audit entry |
| Performance | docs/perf/phase12-intelligence.json |
| AI cost monitoring | Intelligence Center → AI section; `ai_usage_events`; tests assert cost/tokens recorded and no text stored |
| Offline regression | Phase 6 suites in the full run; insights/assistant offline UI: NOT EXECUTED in browser |
| Notification automation | `intelligence.test.ts › automation…` |
| Anomaly detection | `intelligence.test.ts › anomaly detection` (4 tests) |

### Final gate run (2026-10-05, after all changes)

```
npx tsc --noEmit   → exit 0
npx eslint .       → exit 0
npx vitest run     → Test Files 39 passed | 3 skipped (42); Tests 336 passed | 9 skipped (345); 279 s
npx next build     → success
PERF=1 npx vitest run tests/phase12/perf.test.ts → 1 passed (docs/perf/phase12-intelligence.json)
```

Skipped: `tests/perf/scale.test.ts` and `tests/phase12/perf.test.ts` run only with `PERF=1`; one Phase 6 test file is skipped by design (see its header).

## GO / NO-GO checklist (§68)

| Stop condition | Present? | Evidence |
|---|---|---|
| AI can directly modify financial records | No | source scan; money fingerprint tests; browser QA |
| AI can bypass authorization | No | per-tool `requirePermission`; denial tests |
| AI can access another tenant | No | tenant isolation test |
| AI can manipulate payments | No | no payment tool; proposal → existing endpoint |
| AI can modify balances | No | money fingerprint unchanged |
| AI can grant entitlements | No | no entitlement/flag/subscription writes (scan) |
| Prompt injection can change tool permissions | No | injection tests |
| Sensitive information exposed | No | minimisation, masking, no text in logs |
| AI outputs financial numbers without authoritative data | No | answers = keys + DB values, compared to SQL |
| Critical anomaly detection causes unsafe automatic action | No | detectors/reviews write only review records |
| AI failures block core operations | No | provider failure, flag off tests; home degrades without Phase 12 tables |
| Uncontrolled AI spending | No | quota, budget, timeout, token cap |
| P0 security issue | No | — |
| Critical financial regression | No | full suite green |

**Decision: GO** for Phase 12 as delivered (deterministic intelligence on; assistant and automation flag-gated, off by default). **Keep `ai_model_provider` off** until a provider is configured and evaluated.
