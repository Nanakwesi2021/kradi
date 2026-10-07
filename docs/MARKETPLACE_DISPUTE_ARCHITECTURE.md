# KREDI Phase 21: Marketplace Dispute Architecture

## 1. Overview & Objectives

In B2B commerce, order disputes arise from broken goods, short shipments, delivery delays, or service non-conformity. Phase 21 establishes a formal, auditable dispute resolution domain (`src/server/marketplace/disputes.ts`) that manages claims without granting arbitrary or unmonitored financial power to support representatives.

---

## 2. Dispute State Machine & Resolution Flow

```
     [Merchant / Provider Opens Dispute]
                     │
                     ▼
                 ┌──────┐
                 │ OPEN │
                 └───┬──┘
                     │ (Platform admin triage)
                     ▼
             ┌──────────────┐
             │ UNDER_REVIEW │
             └───────┬──────┘
                     │
         ┌───────────┴───────────┐
         ▼                       ▼
    [RESOLVED]               [REJECTED]
(Action taken:           (Claim unsubstantiated,
 Replacement or           Order stands)
 Formal Refund)                  │
         │                       │
         └───────────┬───────────┘
                     ▼
                 [CLOSED]
```

### Transition Guards:
- Disputes can only be opened against confirmed, processing, fulfilling, or completed marketplace orders.
- Only the purchasing merchant or the providing partner can initiate a dispute.
- Resolution (`resolved` or `rejected`) requires an authenticated Platform Admin with the `marketplace.dispute` permission.

---

## 3. Immutable Dispute Timeline (`marketplace_dispute_events`)

Every message, piece of evidence, state transition, and note is recorded in `marketplace_dispute_events`:
- `id` (ULID)
- `dispute_id`
- `actor_type`: `'merchant'` | `'provider'` | `'admin'`
- `actor_id`: User ID of the participant
- `event_type`: `'opened'` | `'message'` | `'evidence_uploaded'` | `'status_changed'` | `'resolved'`
- `payload`: JSON containing message text, photo attachment URLs, and formal decision reasons.

---

## 4. Financial Non-Interference Principle

Administrative resolution of a dispute **never performs direct writes to customer balances or double-entry ledgers**:
1. When an admin resolves a dispute in favor of a merchant, the dispute state updates to `resolved` with a documented `resolution_notes` and `refund_amount_minor`.
2. The monetary refund must be executed through the authoritative Phase 5 / Phase 17 refund and credit note workflow, ensuring complete double-entry integrity, trigger validation, and hash-chain preservation.
3. Verified via integration tests (`tests/phase21/disputes.test.ts`).
