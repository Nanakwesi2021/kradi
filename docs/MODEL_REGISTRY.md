# Model registry (Phase 18 §21–§22, §53, §60)

The registry is code: `src/server/intelligence/registry.ts` (`REGISTRY`). Deployment state is database: `model_deployments`, with history in `model_deployment_events` (append-only, trigger-enforced). Admin screen: Intelligence → Models.

## Inventory (2026-10-06)

| Model id | Type | Versions (status) | Deployed: active / shadow | Owner | Audience | Purpose |
|---|---|---|---|---|---|---|
| `assistant-intent-rules` | rules | intent-rules/1 (RETIRED), **intent-rules/2 (ACTIVE)** | intent-rules/2 / — | platform_owner | merchant | Question → closed intent |
| `assistant-intent-classifier` | llm_prompt | classifier-prompt/1 (EXPERIMENTAL), hash `B0dE4mwiEAZ9tkkp` | — / — | platform_owner | merchant | Fallback classifier (READ intents only) |
| `anomaly-rules` | rules | anomaly-rules/1 (ACTIVE) | anomaly-rules/1 / — | security_admin | admin | Risk and operations signals for review |
| `churn-rules` | rules | churn-rules/1 (ACTIVE) | churn-rules/1 / — | platform_owner | admin | Merchant inactivity risk with reasons |
| `merchant-health` | rules | merchant-health/1 (ACTIVE) | merchant-health/1 / — | platform_owner | admin | Operational shop state |
| `repayment-pattern` | statistical | repayment-pattern/1 (SHADOW) | — / repayment-pattern/1 | platform_owner | merchant | Later than the customer's own rhythm |
| `payment-delay` | statistical | payment-delay/1 (SHADOW), payment-delay/2 (**RETIRED**), payment-delay/3 (SHADOW) | — / payment-delay/3 | platform_owner | merchant | P(no repayment in 14 days) |
| `reconciliation-priority` | rules | recon-priority/1 (ACTIVE) | recon-priority/1 / — | finance_admin | finance | Work-queue order, grouping, candidates |
| `reminder-policy` | rules | reminder-policy/1 (ACTIVE) | reminder-policy/1 / — | platform_owner | merchant | Reminder gate |
| `insights` | rules | insights/1 (ACTIVE) | insights/1 / — | platform_owner | merchant | Daily facts |
| `revenue-forecast` | statistical | forecast-ols/1 (ACTIVE) | forecast-ols/1 / — | platform_owner | admin | Next-month revenue (indicative) |

**Per version, the registry records:**
- status;
- introduction date;
- notes, including the reason for retirement;
- the content hash for prompts.

**The model card** (purpose, scope, inputs, outputs, limitations, known biases, data period, evaluation, audience, high-impact flag) is in MODEL_CARDS.md.

**Not recorded per version:**
- Training and evaluation periods: no model is trained. Evaluation runs and datasets are recorded in `docs/perf/phase18-eval.json` and `phase18-golden.json`.
- Deployment and retirement dates live in `model_deployment_events`.

## Lifecycle (§22)

```text
EXPERIMENTAL → VALIDATING → SHADOW → ACTIVE → DEPRECATED → RETIRED
```

| Rule | Enforced by |
|---|---|
| Only ACTIVE or DEPRECATED versions may serve users (be `active`) | `setDeployment` (VERIFIED) |
| EXPERIMENTAL / VALIDATING / SHADOW versions may only run in shadow | same (VERIFIED) |
| RETIRED versions may not run at all | same (VERIFIED) |
| Unregistered versions are refused | same (VERIFIED) |
| A status change (e.g. SHADOW → ACTIVE) is a **code change** with review, citing evaluation results | Registry is code |
| Deploy, shadow and rollback need `intelligence.manage` + step-up; reason ≥ 10 characters; audited | VERIFIED |

## Rollback (§60)

| What | How |
|---|---|
| Deployment (active / shadow) | `POST /api/admin/intelligence/models/{id}` `{action: "rollback"}`: restores the state before the last change (VERIFIED) |
| Rule or estimator code | Git revert. The registry keeps the previous version's entry (e.g. `intent-rules/1`), and stored predictions keep their version and feature versions |
| Prompt | New prompt version with the old text. The hash test forces a version on any text change |
| Feature definitions | New `_vN`. Old predictions keep the feature versions they used |
| Provider | `ai_model_provider` flag off → rules only (instant) |
