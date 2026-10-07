# Intelligence operations runbook (Phase 18)

**Audience:** platform owner and admins with `intelligence.view` / `.review` / `.manage`.
**Screen:** Admin → Intelligence (sections: Merchant health, Models, Model health, Rule feedback).

## Daily (5 minutes)

1. **Model health → Drift.** Any version at **Material** (PSI ≥ 0.25)?
   - Check the data first: a data-quality problem, a new merchant cohort, a seasonal effect.
   - If the version is ACTIVE and the shift is unexplained, roll back (below) or turn the related flag off.
2. **Model health.** "Predictions waiting for an outcome" should not grow day after day. If it does, the intelligence job is not running (Health → Jobs).
3. **Merchant health.** Work AT_RISK shops by their signals; DORMANT shops go to the success team's call list. Never contact a merchant with the words "risk" or "score".
4. **Anomalies:** as before (Phase 12 runbook in INTELLIGENCE_ENGINE.md).

## Weekly

- **Evaluation table:** compare shadow versions with the active one (n, Brier, AUC, precision, recall).
- **Feedback:** `false_positive` / `incorrect` counts per model version (Models API, `feedback`).
- **Fairness:** `GET /api/admin/intelligence/fairness?model=repayment-pattern` (and `payment-delay`, `merchant-health`). Read flagged groups with the per-shop picture (MODEL_EVALUATION.md §5).

## Changing a deployment

| Action | Where | Needs |
|---|---|---|
| Put a version in shadow | Models → *Run in shadow* | `intelligence.manage`, step-up, reason |
| Serve a version (active) | Models → *Deploy* (ACTIVE / DEPRECATED versions only) | Same, plus the MODEL_GOVERNANCE promotion criteria met and recorded |
| Roll back | Models → *Roll back*: restores the state before the last change | Same |
| Stop serving entirely | Deploy with no version, or turn off the feature flag (`merchant_insights`, `merchant_assistant`) | Same / `flags.update` |

## Job

The `intelligence` job runs every 15 minutes and does the following:

| Step | Behaviour |
|---|---|
| anomalies | Phase 12 detectors |
| reminders | Automated reminders (policy-gated) |
| aiRetention | Purge AI usage metadata |
| **snapshot** | Once per day, skipped if today's health snapshot exists |
| **outcomes** | Fill outcomes whose horizon passed |
| **drift** | Count material drifts; logs `intelligence.drift` |
| **predictionRetention** | Delete predictions older than the setting |

Run manually:

```text
POST /api/internal/jobs/intelligence
```

Use `Authorization: Bearer $KREDI_CRON_SECRET`.

## Logs to watch

| Log | Meaning | Action |
|---|---|---|
| `intelligence.drift` | Material shift for a model version | Investigate; roll back if ACTIVE and unexplained |
| `intelligence.data_quality_unusable` | A shop's ledger failed the gate: no predictions for it | Should be impossible (DB constraints). Treat as P1: Integrity → run full checks |
| `ai.model_failed` | Provider error or timeout; rules answered | Check the circuit and provider status |
| `event.dispatch_failed` | Not intelligence-specific | QUEUE_RUNBOOK |
