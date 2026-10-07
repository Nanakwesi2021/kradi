# KREDI Phase 21: Marketplace Payment Architecture & Financial Boundaries

## 1. Core Financial Principle

The KREDI marketplace **never contains an independent or isolated payment processor**. All financial movements resulting from marketplace orders flow through KREDI's existing, hardened payment infrastructure (Phase 5 Checkout and Phase 17 B2B Payment Intents).

### The Invariant Flow
```
┌───────────────────────────────────────┐
│        Marketplace Order              │
│  (Total: 4,500.00 MAD / 450,000 minor)│
└──────────────────┬────────────────────┘
                   │ Emits commercial intent
                   ▼
┌───────────────────────────────────────┐
│       Existing Payment Intent         │
│     (Phase 5 / Phase 17 Service)      │
└──────────────────┬────────────────────┘
                   │
         ┌─────────┴─────────┐
         │ Payment Method    │
         ▼                   ▼
┌──────────────────┐ ┌──────────────────┐
│ CMI / Card / M-W │ │ Supplier Credit  │
│ External Gateway │ │ (B2B Terms)      │
└────────┬─────────┘ └────────┬─────────┘
         │ Webhook Signature  │
         │ Verified by Server │
         ▼                    ▼
┌───────────────────────────────────────┐
│     Authoritative Financial Domain    │
│            (Domain A Engine)          │
└──────────────────┬────────────────────┘
                   │
                   ▼
┌───────────────────────────────────────┐
│   Cryptographic Double-Entry Ledger   │
│         (ledger_transactions)         │
│   *Protected by database triggers*    │
└───────────────────────────────────────┘
```

---

## 2. Prohibition of Direct Ledger Mutations

Under no circumstance does code in `src/server/marketplace/*` execute:
```sql
-- STRICTLY FORBIDDEN IN MARKETPLACE DOMAIN:
INSERT INTO ledger_transactions (...) VALUES (...);
UPDATE customer_accounts SET balance_minor = ...;
```

### Static Analysis Verification
A dedicated automated static code analysis test in `tests/phase21/financial-invariants.test.ts` scans all source files under `src/server/marketplace/` to ensure zero references to `ledger_transactions` or `customer_accounts.balance_minor`.

### Dynamic Invariant Verification
A dynamic test executes an entire end-to-end marketplace flow (Provider application → Verification → RFQ → Quote Acceptance → Order Creation → Completion → Commission Calculation) and asserts:
1. `SELECT COUNT(*) FROM ledger_transactions` before = after.
2. `SELECT balance_minor FROM customer_accounts` before = after.

Both invariants hold with 100% compliance.

---

## 3. Webhook Security & Idempotency

When marketplace orders are settled via card or digital wallet (e.g. CMI gateway in Morocco):
- Signatures (HMAC-SHA256) are validated by the platform payment service prior to state mutation.
- Client-side callbacks are untrusted; order payment states change only upon validated server-to-server webhook delivery.
- All webhook events are logged in the event outbox with deduplication against event IDs.
