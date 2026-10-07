# AI governance (Phase 18 §75–§77)

**Owner:** the platform owner (`platform_owner`) until a named AI owner exists. Security-relevant changes are co-reviewed by a `security_admin`.

## Approved use cases

| Use | Constraint |
|---|---|
| Classify a merchant's question into a closed read intent | Rules first; model optional, minimised input, schema-validated output |
| Explain facts (insights, anomalies, exceptions, health) | Written templates with database values; no model-written text |
| Estimate repayment timing for the merchant's own customers | Shadow until the promotion criteria pass; estimates labelled as such; never shown to the customer |
| Prioritise and group work (reconciliation, anomalies) | Read-only; acting is the existing workflow |
| Propose a payment the merchant typed | Merchant confirms; the payment endpoint executes |

## Restricted (needs written approval by the platform owner and a reviewer, recorded in the registry notes)

- Turning on `ai_model_provider` (needs a classifier evaluation: ≥ 300 labelled questions per language).
- Any new tool for the assistant (must be READ or RECOMMEND; never EXECUTE).
- Promoting any estimator to ACTIVE (MODEL_GOVERNANCE.md criteria).
- Sending any new field to a model provider (privacy review: AI_DATA_POLICY.md).

## Prohibited (§76), unless approved after legal and risk review

- Public or customer-facing credit scores; any customer score.
- Automated lending decisions, credit approval or denial.
- Changing a credit limit, fee, balance, refund, settlement, subscription or permission by AI or by a prediction.
- Discriminatory profiling; inference of sensitive attributes (ethnicity, religion, health, political views, gender, age).
- Autonomous transfers, balance changes, refunds or settlement approval.
- Suspending an account based solely on a prediction or signal.
- Using customer location or device fingerprints (not collected).

**How "prohibited" is enforced in code (VERIFIED):**
- AI tools are a closed list with no write tool.
- Intelligence code writes only its own tables (guard tests: Drizzle and raw SQL).
- No intelligence module imports a ledger, payment, refund, status or flag writer.
- Model output is limited to read intents.
- Predictions have no consumer that acts on them.

## Reviews

| Review | When | Checklist |
|---|---|---|
| Security | New tool, new provider, new prompt | Injection (golden safety set), tenant isolation tests, tool authorization, secrets not in client bundles |
| Privacy | New input to a model or estimator | Minimum necessary; no personal data to providers; retention set |
| Model | Promotion, retirement | MODEL_GOVERNANCE.md |

## Deployment and retirement

- Registry status changes are code changes. Deployment changes are audited admin actions, with rollback.
- Retired versions keep their code while stored predictions reference them (until retention deletes those predictions).

## Prompt management (§53)

| Prompt | Version | Hash | Author / date | Change reason | Evaluation |
|---|---|---|---|---|---|
| Classifier system prompt | classifier-prompt/1 | `B0dE4mwiEAZ9tkkp` | Phase 12 / 2026-09 | Initial | NOT_TESTED on a provider |

- A test fails if the prompt text changes without a new version and hash.
- Each usage row stores `prompt_version`.
- Prompts are server-only constants: never sent to clients, never in a client bundle (`server-only` import).

## Audit trail (§48)

- `ai_usage_events` per assistant call, without prompt or answer text:
  - shop, user, feature, intent;
  - provider, model, prompt version;
  - status, policy decision, tools requested and executed;
  - tokens, latency, estimated cost, time.
- Organization is derivable from the shop.
- Proposals are audited (`ai.action_proposed`).
