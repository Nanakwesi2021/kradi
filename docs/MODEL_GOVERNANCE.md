# Model governance (Phase 18 §22–§23, §57, §60–§62)

## Promotion path

| Step | Gate | Who |
|---|---|---|
| EXPERIMENTAL | Code merged with a registry entry, model card, tests; runs nowhere by default | Engineer + reviewer |
| VALIDATING | Offline evaluation (backtest / golden set) recorded in MODEL_EVALUATION.md | Engineer |
| SHADOW | `setDeployment(shadow)`: records predictions, nobody sees them | `intelligence.manage` (step-up) |
| ACTIVE | **All** of the criteria below, recorded in MODEL_EVALUATION.md, then a code change of the version's status, then `setDeployment(active)` | Platform owner + one reviewer (two people) |
| DEPRECATED | Replaced but still able to serve | Code change |
| RETIRED | Must not run; code kept while stored predictions reference it | Code change |

## Criteria for ACTIVE (merchant-facing estimators)

1. ≥ 30 days in SHADOW on **real** pilot data, with ≥ 500 predictions whose outcome is known.
2. Calibration within ±0.10 in every bin with n ≥ 50.
3. Beats the trivial baseline (the shop's base rate) on Brier score.
4. Fairness report reviewed (language, shop size): no flagged group left unexplained.
5. Drift stable for the last 14 days.
6. The text shown is factual and labelled as an estimate (§10, §13, §56). No percentage is shown unless the model is calibrated.
7. Rollback tested (deployment rollback leaves the previous state).

**Status on 2026-10-06:**
- `repayment-pattern/1` and `payment-delay/3` meet criterion 2 only partially, on synthetic data. Criterion 1 cannot be met: there is no pilot.
- They stay in SHADOW.

## High-impact outputs (§57, §62)

| Output | Review | Decision trace |
|---|---|---|
| Anomaly / risk signal | `open → confirmed / dismissed / false_positive / escalated / resolved` by `intelligence.review` | Anomaly record: rule, version, evidence, reviewer, note, time |
| Reconciliation exception (Phase 17) + priority/suggestions | `open → investigating → resolved / waived / escalated`, four-eyes above the threshold | Exception events + audit; assist view audited with version |
| Payment proposal (assistant) | Merchant Confirm or Cancel | `ai.action_proposed` audit + payment audit with the same operation id |
| Model deployment change | `intelligence.manage` + step-up | `model_deployment_events` + audit |

**Mapping to the §57 review states:**
- PENDING_REVIEW = `open` / `investigating` / `pending` approval;
- APPROVED = `confirmed` / `resolved` / `executed`;
- REJECTED = `dismissed` / `false_positive` / `rejected`;
- EXPIRED = approval `expired` (72 h).

**Traceability:** every stored prediction keeps:
- input features and their versions;
- the quality report;
- model id and version, mode (active/shadow);
- data-through and generated-at;
- the outcome.

## Shadow comparison (§61)

- One shadow slot per model, so the current and new version run on the **same subjects and days**.
- `storedEvaluation` reports each version side by side.
- To compare two non-active versions, alternate the shadow slot (as `tests/phase18/eval.test.ts` does).
- Phase 19: two shadow slots.

## Incidents

See AI_INCIDENT_RESPONSE.md. The first move is always a flag off, a deployment rollback, or both.
