# Billing runbook (Phase 16 §35, §58)

**Status (re-validated in Phase 16):**
- KREDI platform billing consists of plans (`subscription_plans`) and subscriptions (`merchant_subscriptions`) assigned by a finance admin (`PUT /api/admin/merchants/:id/subscription`).
- **Subscription payment collection is not built:** no billing provider, no invoices, no renewal charge, no refunds and no billing webhooks. The resilience scenarios in §35 cannot be tested yet.
- **No subscription** means the single-shop defaults (Phase 13 entitlements).

**Invariant (verified):** customer credit records are fully independent from platform billing.
- `past_due`, `cancelled` and `paused` only block *growth* (adding shops, regions or staff over the limit).
- They never block posting credits or payments, reading balances, sync, or customer access.
- Tested: `tests/phase13/billing-staff.test.ts`.

| Symptom | Diagnosis | Safe action | Dangerous action |
|---|---|---|---|
| Organization cannot add a shop or staff member | `GET /api/org/:orgId/billing` (plan, status, usage); error `plan_limit` or `billing_inactive` | Finance admin updates the plan or status (audited) | Raising limits without a commercial agreement |
| Merchant reports "app blocked" | Billing never blocks money operations. Check instead: merchant/shop `status` (suspended/restricted, Phase 7) | Support follows SUPPORT_RUNBOOK | Suspending a merchant for non-payment without the documented lifecycle steps |
| Subscription changed by mistake | `audit_logs` `admin.subscription_changed` | Set it back (audited); no customer data is touched | — |

**When a billing provider is integrated,** this runbook must be extended with renewal failure, dunning (grace period), duplicate and delayed webhooks, invoice generation and refunds. It must reuse the payment patterns: a verified provider state, idempotency keys, and a state machine with `needs_review`.
