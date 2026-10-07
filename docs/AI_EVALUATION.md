# AI evaluation (Phase 12 §57–§58)

> **Phase 18:** the current evaluation (golden set per language, backtests, shadow outcomes, drift, fairness) is in [MODEL_EVALUATION.md](MODEL_EVALUATION.md); the inventory is in [MODEL_REGISTRY.md](MODEL_REGISTRY.md). This page keeps the Phase 12 record.

## What is deployed

| Component | Type | Version | Evaluation |
|---|---|---|---|
| Intent parser | Rules (regex, EN/FR/AR/Darija) | in code | Unit tests: the §30 questions, all 15 suggestion chips (5 × 3 languages), payment phrasing in 3 languages, "no amount → unknown" |
| Model intent fallback | Optional classifier | `ai_model` setting | **NOT EVALUATED**: no provider configured. Output validation is tested with a fake adapter (malformed, extra keys, actions, amounts → rejected). Must be evaluated on a labelled question set before `ai_model_provider` is turned on. |
| Anomaly rules | Rules | `anomaly-rules/1` | Each rule has a positive test; precision is computed from human reviews only once ≥ 10 reviews exist per rule (`ruleFeedback`). **No production precision/recall yet**: no pilot data in this repository. |
| Churn | Rules | `churn-rules/1` | Rule tests. A statistical model was **not deployed**: no labelled churn outcomes exist, so precision/recall/drift could not be measured (§57: no model without measurable evaluation). |
| Forecast | OLS trend | in code | Exactness test on synthetic data (5 months → expected next-month value); returns `INSUFFICIENT_DATA` under 3 months. Accuracy on real data: NOT MEASURED (no billing history). |
| Support classifier | Keyword rules | in code | Tests on EN/FR/AR examples. Accuracy on real cases: NOT MEASURED. |

No evaluation number in this repository is invented: where data does not exist, this page and the Phase 12 report say NOT MEASURED.

## Traceability

Every anomaly row stores `detector_version`; every churn result carries `modelVersion`; every reminder decision carries `policyVersion`; every assistant call stores `provider` and `model` in `ai_usage_events`.

## Before enabling a model in production

1. Build a labelled set (≥ 300 real, anonymised merchant questions per language).
2. Measure intent accuracy per language and the rule-only baseline.
3. Record model id, date, set version and results here.
4. Enable `ai_model_provider` for one pilot cohort; watch `rejected_output` and cost in the Intelligence Center.
