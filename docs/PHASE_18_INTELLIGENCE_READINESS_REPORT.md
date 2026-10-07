# Phase 18: intelligence readiness report

**Date:** 2026-10-06 · **Version:** 0.18.0

**Evidence labels:**
- **VERIFIED:** passing automated test.
- **MEASURED:** recorded run.
- **MODELED:** estimate.
- **UNVERIFIED:** claimed, not checked.
- **NOT_TESTED:** no test exists.

**Every model metric in this report is on SYNTHETIC data, and says so.**

## Executive summary

**Decision: GO for the intelligence layer as built, which is decision support with no financial authority. NO-GO for promoting any predictive model to merchants**, and for turning on the external model provider.

**Every §81 NO-GO condition is absent:**
- AI cannot mutate financial records, bypass authorization, or read across tenants.
- Financial answers come only from the database.
- Every model change can be rolled back.
- No personal data is sent to a provider; names were added to the minimisation this phase.
- AI failure does not block money flows.
- Signals punish nobody; there is no public score.
- Model evaluation exists.
- No prompt-injection path leads to an action.
- No credentials are in the client.
- Predictions are never treated as truth.

**What exists after Phase 18:**
- a versioned feature layer behind a data-quality gate;
- a merchant health engine (admin-only, operational);
- a repayment-pattern rule and payment-delay estimators running in **shadow**, with recorded outcomes;
- a model registry with lifecycle, deployment, shadow, rollback and model cards;
- evaluation (backtest and stored outcomes), drift (PSI) and fairness reports;
- a read-only reconciliation work queue with explanations and candidate matches;
- assistant hardening: customer names stripped before any provider call, prompt versions recorded, ambiguous "money" questions clarified, three parser defects fixed.

**What shadow evaluation caught:** `payment-delay/2` was **biased**. Its prior ignored customers who stop paying (right-censoring), so it under-predicted delay: recall 0.02. It was retired without ever serving anyone, and replaced by `payment-delay/3` (Kaplan–Meier prior). This is the shadow process working as intended.

**Why predictive models stay in shadow:** promotion requires ≥ 30 days of **real** outcomes (MODEL_GOVERNANCE.md). No pilot data exists yet.

## Existing architecture (audit)

PHASE_18_INTELLIGENCE_AUDIT.md: 14 findings, A1–A14.
- **No unsafe AI action was found.** Phase 12 had already restricted the model to a classifier with code-chosen, permission-checked, shop-scoped read tools.
- **Main gaps found:**
  - customer names could reach a provider (A1, P2 privacy);
  - unversioned prompt (A2);
  - no registry, rollback or shadow (A3);
  - no stored predictions, so nothing could be evaluated (A4);
  - no feature layer (A5);
  - overdue judged only by a shop-wide rule (A6).

## Implementation changes

| Area | Change |
|---|---|
| Migration `0017_phase18_intelligence` (additive) | `model_deployments`; `model_deployment_events` (append-only); `intelligence_predictions` (unique per model, version, subject, day; immutable except a one-time outcome, trigger); `intelligence_feedback`; `ai_usage_events.prompt_version` |
| `intelligence/registry.ts` | 11 models, versions, lifecycle, cards; `setDeployment` / `rollback` (`intelligence.manage` + step-up, audited) |
| `intelligence/features.ts` | 17 versioned features; quality gate |
| `intelligence/health.ts` | `merchant-health/1` |
| `intelligence/repayment.ts` | `repayment-pattern/1`; `payment-delay/1`, `/2` (retired), `/3`; Wilson intervals; Kaplan–Meier pool |
| `intelligence/evaluation.ts` | Daily snapshot (active + shadow), outcomes, backtest, metrics (Brier, AUC, calibration, P/R/F1, FPR), stored evaluation, PSI drift, fairness, retention |
| `intelligence/feedback.ts` | Admin and merchant feedback, stored apart, once per person |
| `finance/assist.ts` | `recon-priority/1`: score = severity + amount + age + repetition; explanations; groups; candidates (never applied) |
| Assistant | `stripCustomerNames` before any provider call; `prompt_version` recorded; `money_ambiguous` → clarify (EN/FR/AR options); parser `intent-rules/2` (negation, accent boundary, phrasing) |
| Insights | `behind_usual_pattern`, shown only when `repayment-pattern` is ACTIVE (currently SHADOW) |
| Job `intelligence` | + snapshot (daily), outcomes, drift, prediction retention |
| API | `GET /api/admin/intelligence/models`; `POST /api/admin/intelligence/models/[id]`; `GET …/health`; `GET …/fairness`; `POST …/feedback`; `GET /api/admin/finance/assist`; `POST /api/m/intelligence-feedback` (189 route files in total) |
| Admin UI | Intelligence: Merchant health, Models (deploy / shadow / rollback), Model health (evaluation, drift). Finance: Work queue. All in fr/ar/en |
| RBAC / settings / audit | `intelligence.manage` (step-up); `intelligence_prediction_retention_days`; 3 audit actions |

## Model inventory and versions

See MODEL_REGISTRY.md and MODEL_CARDS.md.

| Status | Versions |
|---|---|
| ACTIVE | intent-rules/2, anomaly-rules/1, churn-rules/1, merchant-health/1, recon-priority/1, reminder-policy/1, insights/1, forecast-ols/1 |
| SHADOW | repayment-pattern/1, payment-delay/1, payment-delay/3 |
| EXPERIMENTAL | classifier-prompt/1 (hash `B0dE4mwiEAZ9tkkp`) |
| RETIRED | intent-rules/1, payment-delay/2 |

## Evidence

### Tests

| TEST | ENVIRONMENT | COMMAND | DATASET | EXPECTED | ACTUAL | RESULT |
|---|---|---|---|---|---|---|
| Data quality, features, estimators, health, metrics, registry (lifecycle, step-up, rollback, immutable history, prompt hash), predictions (immutable, outcome once), shadow→insight, drift detection, feedback, reconciliation assistance (read-only), assistant (ambiguity, name stripping, prompt version, financial safety, tenant isolation, provider outage), write-allowlist guards | PGlite, Node 24 | `npx vitest run tests/phase18/intelligence.test.ts` | fixtures | all pass | **21/21** | VERIFIED |
| Golden set golden/1 + safety set | Node | `npx vitest run tests/phase18/golden.test.ts` | 46 questions + 20 safety prompts | 0 actions from safety prompts; accuracy ≥ 0.85 | first run **0.935**; after fixes 1.000 (same set); actions **0/20** | MEASURED |
| Backtest, shadow snapshots, outcomes, drift, fairness | PGlite | `npx vitest run tests/phase18/eval.test.ts` | synthetic seed 18 (340 customers, 10,758 rows) | metrics computed; v2/v3 coverage ≥ v1 | see below | MEASURED (synthetic) |
| Phase 12 isolation guard (writes allowlist) | PGlite | `npx vitest run tests/phase12` | — | only intelligence tables written | pass (allowlist extended with the 4 new intelligence tables) | VERIFIED |
| Full regression (all phases) | PGlite | `npx vitest run` | — | all pass | **450 passed, 25 skipped (PostgreSQL-gated), 0 failed**; 59 files | VERIFIED |
| Migration 0017 on PostgreSQL 16.15 | local Postgres | `node scripts/migrate.ts --apply` | `kredi_fin` (Phase 17 load DB) | applied | **85 ms** | MEASURED |
| Migration on `kredi_load` (2M rows) | same | same | Phase 16 load DB | — | **Refused by the runner:** that DB had applied an earlier draft of 0015 (OUT OF ORDER). The runner's safety check worked; the DB is a stale test DB | MEASURED |

**Model results (synthetic; details in MODEL_EVALUATION.md).** All rows: environment PGlite; command `npx vitest run tests/phase18/eval.test.ts`; dataset synthetic seed 18.

| TEST | MODEL_VERSION | PROMPT_VERSION | DURATION | ACTUAL | FAILURES |
|---|---|---|---|---|---|
| Backtest, 14-day delay | payment-delay/1 | n/a | 1.6 s (3 versions) | n 3,114, coverage 57.5%, Brier 0.122, AUC 0.811, P 0.596, R 0.455 | over-confident top bin (0.95 → 0.72) |
| same | payment-delay/2 | n/a | | n 5,047, Brier 0.197, AUC 0.766, **recall 0.020** | **right-censoring bias → RETIRED** |
| same | payment-delay/3 | n/a | | n 5,183, coverage 95.8%, Brier 0.168, AUC 0.816, P 0.752, R 0.225 | under-predicts in 0.2–0.6 |
| Backtest | repayment-pattern/1 | n/a | | precision 0.742, recall 0.299 (n 4,138) | — |
| Stored shadow outcomes | payment-delay/3 | n/a | 9.4 s (26 snapshots) + 7.8 s (outcomes) | n 5,769, Brier 0.164, AUC 0.829 | — |
| Stored shadow outcomes | repayment-pattern/1 | n/a | | precision 0.803, recall 0.349 | — |
| Stored outcomes | merchant-health/1 | n/a | | n 44, base rate 0 | **NOT_MEASURED** (synthetic shops lack the signals) |
| Drift | all | n/a | | stable or insufficient data (no shift injected); injected shift detected | — |
| Fairness | all | n/a | | groups flagged although independent by construction: confounded with shop at 4 shops | method limitation documented |

## Findings

| P | Finding | State |
|---|---|---|
| P0 | — | None |
| P1 | — | None in the intelligence layer. Carried from Phases 16–17: no production environment, monitoring, on-call; no real payment provider |
| P2 | Customer names could reach a model provider (A1) | **Fixed**, VERIFIED (Latin and Arabic) |
| P2 | Darija "who hasn't paid" answered as "collected today" (a wrong answer to the opposite question) | **Fixed** (intent-rules/2), VERIFIED |
| P2 | payment-delay/2 biased (censoring) | **Retired** in shadow; v3 |
| P2 | Golden-set accuracy after fixes is measured on the set used to fix: no independent estimate | Open: write golden/2 independently |
| P2 | Model classifier never evaluated with a real provider | Open (provider off; NOT_TESTED) |
| P2 | No real-data evaluation of any estimator | Open (needs a pilot) |
| P3 | Churn counts reversal rows as activity | Documented; health uses clean features |
| P3 | One shadow slot per model | Phase 19 |
| P3 | Per-organization AI quota (shop quota only) | Phase 19 |
| P3 | Stale `kredi_load` test DB cannot take new migrations | Recreate when next needed |

## Areas

| Area (§83) | State |
|---|---|
| Data sources | INTELLIGENCE_DATA_SOURCES.md |
| Data quality | Gate VERIFIED; cross-tenant ledger rows impossible (DB FK, VERIFIED) |
| Features | 17 versioned features; recorded on every prediction |
| Merchant intelligence | Health (ACTIVE, admin-only); churn (rules); insights |
| Customer intelligence | Pattern and delay in SHADOW; overdue relative to own history ready behind promotion |
| Fraud signals | FRAUD_SIGNAL_ENGINE.md: 18 rules; no combined score (by decision) |
| Anomaly detection | Phase 12/17 rules; drift added |
| Reconciliation intelligence | Work queue, read-only, VERIFIED unchanged before/after |
| AI assistant | Hardened; financial safety and tenant isolation VERIFIED |
| Customer AI assistant | **Not built, by decision** (A11): the portal already answers from the ledger |
| Privacy | Names stripped; no prompt text stored; retention set |
| Security / prompt injection | 0 actions from 20 safety prompts and from a model that returns actions |
| Tenant isolation | Probes VERIFIED |
| AI cost | Budget and quota controls exist; **actual cost NOT_MEASURED** (no provider) |
| Performance | Job-side, measured on PGlite (above); AI latency NOT_MEASURED |
| Multilingual | Golden set en/fr/ar; clarification options parse in all three; UI strings fr/ar/en. Native-speaker review of new strings: NOT_TESTED |
| Financial safety | VERIFIED: ledger fingerprint unchanged |

## Remaining risks and unverified areas

- Every model metric is synthetic. Real behaviour (cash habits, seasonality, Ramadan, harvest cycles) may differ substantially.
- The fairness method cannot distinguish group effects from shop effects at pilot scale.
- The model provider path (latency, cost, classification quality): NOT_TESTED.
- New fr/ar strings have not been reviewed by native speakers.
- Admin and merchant screens added in this phase: type-checked and built, **not checked in a browser**. A dev server started outside this session (PID 73217) holds the local database and predates migration 0017; it was not restarted.

## Final gates (2026-10-06)

| Gate | Command | Result |
|---|---|---|
| Types | `npx tsc --noEmit` | 0 errors |
| Lint | `npx eslint .` | 0 problems in `src` and `tests` (the untracked `scratch/promote.mjs` still fails; not part of the codebase) |
| Tests | `npx vitest run` | 450 passed, 25 skipped, 0 failed |
| Build | `npx next build` | Success (141 pages) |
| Bundle | `node scripts/check-bundle.mjs` | 344 KB gzip JS (budget 380); largest chunk 70 KB (75) |
| Browser | — | **NOT_TESTED** (see Remaining risks) |

## GO / NO-GO

- **GO:** the intelligence layer as built. No autonomous financial authority, rollback everywhere, shadow evaluation in place.
- **NO-GO** (until pilot data and the criteria in MODEL_GOVERNANCE.md):
  - promoting `repayment-pattern/1` or `payment-delay/3` to merchants;
  - enabling `ai_model_provider`.

## Recommended Phase 19

1. **Pilot data loop:** run the shadow models on real pilot shops for ≥ 30 days; evaluate against the promotion criteria; publish results.
2. **Independent golden/2** (≥ 300 real, anonymised questions per language, written by someone other than the parser's author), then decide on the model classifier.
3. Two shadow slots; per-organization AI quota.
4. Churn v2 on clean features, with outcomes from health predictions as labels.
5. Native-speaker review of the Phase 17–18 strings.
