# Network economics (Phase 19)

**Status: ARCHITECTURALLY_READY_NOT_ACTIVATED for measurement; NOT BUILT for rewards. No financial reward, commission, revenue share or partner fee is active.**

## What exists

- Merchant → merchant referrals (Phase 11, `growth/referrals.ts`) with attribution and the new `referral_farming` review signal (shared device or subnet; review, never automatic rejection).
- Counts in `networkMetrics`: memberships, public profiles, connections, consents, partner calls, rejected attempts.

## What is deliberately not built

| Item | Why not |
|---|---|
| Referral cash rewards / credits | Phase 10 billing has plans and entitlements but **no collection** (Phase 17 F10). A reward needs a ledger of what is owed to whom, tax treatment and fraud review. "Do not activate financial rewards until billing/revenue controls are integrated." |
| Partner revenue share / marketplace fees | Needs contracts, invoicing and VAT handling: REQUIRES_LEGAL_REVIEW |
| Customer incentives for connecting | Would pressure consent (a consent bought with a reward is not freely given) |
| Ranking shops by customers, debt or volume | Prohibited (no merchant ranking based on customer debt) |
| Lending marketplace, credit scores, shared debt lists | Prohibited |

## Preconditions before any reward is activated

1. Billing collection integrated and reconciled (Phase 17 F10 closed).
2. A reward ledger separate from the customer credit ledger, with immutable entries.
3. Fraud review on referral signals with a human decision.
4. Legal review of incentives and tax.
5. A feature flag, off by default, with a kill switch.
