# PHASE 25: PAYMENT GATEWAY INTEGRATION & FINANCIAL TRANSACTION VERIFICATION
## FINANCIAL DOMAIN BOUNDARIES & AUTHORITATIVE SOURCE OF TRUTH

**Execution Platform:** Antigravity  
**Target Market:** Morocco  
**Primary Currency:** MAD (Moroccan Dirham)  
**Date:** 2026-10-09  
**Status:** Canonical Architectural Specification  

---

## 1. Principle of Domain Separation

To protect financial integrity, KREDI strictly partitions all financial and commercial operations into five independent domains. **No domain is permitted to directly mutate the database tables, cached balances, or transaction rows of another domain.**

Inter-domain coordination occurs exclusively through validated service contracts, stable reference identifiers, cryptographic signatures, and atomic database transactions.

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│                       EXTERNAL PAYMENT GATEWAY (PAYZONE)                    │
│                 (Processes card / cash transactions externally)             │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │ Verified Webhook / Query
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                 DOMAIN C: EXTERNAL PAYMENT PROCESSING                       │
│      Authoritative Tables: payments, payment_attempts, payment_webhooks     │
│       Tracks: Payment intents, gateway references, attempts, refunds       │
└──────────────┬───────────────────────┬───────────────────────┬──────────────┘
               │                       │                       │
               │ clientOperationId     │ subscriptionId        │ orderId
               │                       │                       │
               ▼                       ▼                       ▼
┌──────────────────────────┐ ┌───────────────────┐ ┌──────────────────────────┐
│         DOMAIN A         │ │     DOMAIN B      │ │         DOMAIN D         │
│  MERCHANT-CUSTOMER DEBT  │ │ PLATFORM BILLING  │ │   COMMERCE & ORDERS      │
│  ledger_transactions     │ │ subscription_plans│ │ marketplace_orders       │
│  customer_accounts       │ │ merchant_subs     │ │ pos_sales, returns       │
└──────────────────────────┘ └───────────────────┘ └──────────────────────────┘
                                       │
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                 DOMAIN E: SETTLEMENT & CLEARING JOURNAL                     │
│      Authoritative Tables: settlement_batches, settlement_items, journals   │
│       Tracks: Provider payouts, interchange fees, merchant receivables      │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Specification of the Five Financial Domains

### Domain A: Merchant-Customer Credit Ledger
- **Scope:** Records informal customer credit debt (*Kounach*) owed to a specific merchant and in-person cash repayments recorded against that debt.
- **Is It Real Money Movement?** **No.** It is a double-entry ledger recording mutual obligations between a customer and a merchant shop.
- **Authoritative Tables:** `ledger_transactions` (immutable, chained), `customer_accounts.balance_minor` (cached, verified by deferred trigger at transaction commit).
- **Invariants:**
  - A customer recording a cash repayment to a merchant is **completely separate** from a customer paying KREDI digitally.
  - No gateway response, webhook callback, or external provider may execute `INSERT INTO ledger_transactions` or `UPDATE customer_accounts` directly.
  - When an authorized digital repayment occurs, Domain C calls `recordPayment()` in `src/server/domain/ledger.ts` with `clientOperationId = payments.id`.
  - The database unique constraint `(shop_id, client_operation_id)` guarantees that exactly one ledger transaction can ever be posted for a given digital payment.

### Domain B: KREDI Platform Billing
- **Scope:** Records subscription charges, feature access tiers, SaaS invoicing, and platform fees owed by merchants to KREDI.
- **Is It Real Money Movement?** Yes, when collected via recurring card tokenization or direct debit.
- **Authoritative Tables:** `subscription_plans`, `merchant_subscriptions`, `fee_schedules`.
- **Invariants:**
  - Platform subscription fees are KREDI revenue; they are never pooled with merchant sales or customer credit.
  - A merchant's subscription status does not alter customer ledger balances.

### Domain C: External Payment Processing
- **Scope:** Tracks digital payment intents, gateway attempts, provider references, 3D-Secure redirects, verified webhook confirmations, and programmatic refunds.
- **Is It Real Money Movement?** Yes, executed externally at the payment institution (Payzone / CMI). KREDI records the verified state of the external transaction.
- **Authoritative Tables:** `payments`, `payment_attempts`, `payment_events`, `payment_webhooks`, `payment_refunds`, `provider_transactions`.
- **Invariants:**
  - Payment success is determined **strictly** by server-side cryptographic signature verification and direct server-to-server inquiry (`provider.getPayment()`).
  - Browser redirects (`/checkout/success`) and front-end URL parameters are treated as completely untrusted hints.
  - An initiated or pending payment holds zero monetary value in KREDI books until transitioned to `succeeded`.

### Domain D: Commerce & Marketplace
- **Scope:** Tracks POS sales, inventory receipts, returns, quotes, and B2B marketplace purchase orders.
- **Is It Real Money Movement?** Commercial inventory and order commitments.
- **Authoritative Tables:** `pos_sales`, `pos_sale_items`, `returns`, `inventory_items`, `marketplace_orders`.
- **Invariants:**
  - Marketplace code never references or queries `ledger_transactions` (enforced via static analysis in `tests/phase21/financial-invariants.test.ts`).
  - Orders link to payment intents via `order.payment_intent_id`. The order status moves to `paid` only after Domain C confirms payment success.

### Domain E: Settlement & Clearing
- **Scope:** Tracks provider payouts to merchants, provider fees (interchange + gateway markup), merchant escrow balances, and bank transfer batches.
- **Is It Real Money Movement?** Yes, interbank transfer from the payment institution to merchant bank accounts.
- **Authoritative Tables:** `settlement_batches`, `settlement_items`, `settlement_adjustments`, `journal_entries`, `journal_lines`.
- **Invariants:**
  - KREDI does not hold customer or merchant funds in custody.
  - Clearing journal entries track provider payables and receivables without co-mingling platform funds.

---

## 3. Matrix of Values and Authoritative Sources

| Financial / Operational Value | Authoritative Source of Truth | Strictly Prohibited Derivations |
|---|---|---|
| **Customer Credit Balance** | `customer_accounts.balance_minor` verified against `ledger_transactions` chain | Payment gateway status, client UI inputs, cache values |
| **Credit Ledger History** | `ledger_transactions` (append-only, immutable) | Provider webhook payloads, audit logs, analytics events |
| **Digital Payment State** | `payments.status` updated via state machine | Client redirect URLs, unverified webhook body |
| **Payment Verification** | Direct `provider.getPayment()` API inquiry | Browser `status=success` query param |
| **Ledger Effect of Payment** | One `ledger_transactions` row with `client_operation_id = payments.id` | Updating customer account balance directly |
| **Refund Validity** | `payment_refunds.status = 'completed'` linked to ledger reversal | Calling provider refund without ledger reversal |
| **Gateway Fees Deducted** | `settlement_items.fee_minor` from provider report | Static fee percentage calculation |
| **Merchant Settlement Payout** | `settlement_batches` imported from provider | Aggregating internal payments table |

---

## 4. Cross-Domain Failure Handling & Non-Coercion Rule

If an external digital payment succeeds at Payzone, but downstream posting to Domain A fails (for example, the customer paid off their debt in cash at the counter 5 minutes earlier, causing `recordPayment` to throw `AMOUNT_EXCEEDS_BALANCE`):

1. **NEVER force the balance negative or invent an artificial adjustment.**
2. **DO NOT overwrite the customer account balance.**
3. **Transition the payment to `succeeded` in Domain C (as funds were legitimately captured at Payzone).**
4. **Set `payments.ledger_status = 'needs_review'` and `payments.review_reason = 'ledger_refused:AMOUNT_EXCEEDS_BALANCE'`.**
5. **Insert an alert into `payment_events` and emit an operational notification.**
6. **Merchant staff can then issue an authorized refund through the refund workflow or credit the customer's wallet according to merchant policy.**

This strict isolation ensures that KREDI's credit ledger remains 100% mathematically consistent and tamper-proof.
