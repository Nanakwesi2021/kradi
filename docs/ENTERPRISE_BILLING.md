# Enterprise billing (Phase 13 §26–§30)

## Audit finding

Phase 10 "commercial infrastructure" consists of two tables (`subscription_plans`, `merchant_subscriptions`). There is no payment collection, invoice or provider. Phase 13 extends those tables; it does **not** create a second billing system and does not invent payment collection.

## Model

- **Billing account = the organization** (`merchants` row). One subscription per organization covers all its shops. There is no per-shop billing (no ambiguity of who pays).
- **Plan limits** (`subscription_plans`): `max_shops`, `max_regions`, `max_staff_members` (+ existing `max_active_customers`, not enforced yet).
- **No subscription** = implicit single-shop plan: 1 shop, 0 regions, staff not limited — exactly what every merchant could do before Phase 13.
- **Entitlements and limits are decided in one module**: `src/server/org/entitlements.ts` (`limitsFor`, `entitled`, `usage`, `requireCapacity`). Callers: create shop, create region, invite.

## Authority

| Who | Can |
|---|---|
| Platform `finance_admin`, `platform_owner` (`billing.manage`, step-up, reason, audited) | define plans (`PUT /api/admin/plans/:id`), set an organization's plan and status (`PUT /api/admin/merchants/:id/subscription`, admin merchant page) |
| `org_owner`, `org_finance` | view plan, status, usage (`GET /api/org/:id/billing`) |
| Everyone else | nothing |

## Billing failure (§30)

`past_due`, `cancelled`, `paused` → `requireCapacity` refuses growth (new shop, region, invitation) with `billing_inactive`. **Operating continues**: credits, payments, receipts, sync, reports. Shops, customers, transactions, balances and audit are never touched by billing code (tested: money fingerprint unchanged across status changes).
