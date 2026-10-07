# KREDI Phase 21: Marketplace Order Architecture

## 1. Overview & Dual Ordering Paths

KREDI Phase 21 supports two distinct commercial purchasing workflows designed for Moroccan commerce:

1. **Direct Catalog Orders**:
   For standardized commodity listings (e.g. 50 boxes of tea, 10 rolls of receipt paper).
   - Merchant selects active listing and quantity.
   - Price calculated directly from listing `price_minor` minus applicable volume offer `discount_bps`.
   - Order created immediately in `submitted` or `confirmed` state.

2. **Quote-Backed (RFQ) Orders**:
   For bulk procurement, custom logistics routes, or negotiated supplier contracts.
   - Merchant issues an RFQ with custom item lines and delivery terms.
   - Provider inspects RFQ and responds with a legally binding Quote with unit prices and explicit validity expiration (`valid_until`).
   - Merchant accepts the quote, which atomically generates the corresponding `marketplace_orders` record referencing `quote_id`.

---

## 2. Order Lifecycle State Machine

```
              [Create Order]
                     │
                     ▼
                 ┌───────┐
                 │ DRAFT │
                 └───┬───┘
                     │ (Submit)
                     ▼
                ┌───────────┐
                │ SUBMITTED │
                └─────┬─────┘
                      │ (Provider acknowledges)
                      ▼
                ┌───────────┐
                │ CONFIRMED │
                └─────┬─────┘
                      │ (Packing / dispatching)
                      ▼
                ┌────────────┐
                │ PROCESSING │
                └─────┬──────┘
                      │ (Shipment in transit)
                      ▼
                ┌────────────┐
                │ FULFILLING │
                └─────┬──────┘
                      │ (Merchant signs proof-of-delivery)
                      ▼
                ┌───────────┐
                │ COMPLETED │ ────► (Triggers Commission Calculation & Review Eligibility)
                └───────────┘

Alternative Exception States:
- CANCELLED: Can occur prior to PROCESSING.
- DISPUTED: Can be opened from CONFIRMED through COMPLETED.
```

---

## 3. Offline Resilience & Idempotency Controls

Moroccan neighbourhood grocers (*Hanouts*) frequently operate in areas with intermittent 4G/LTE connectivity. To guarantee that network drops or retry loops do not produce duplicate orders:

1. **Client Operation ID**: Every order submission payload includes a unique, client-generated UUID (`client_operation_id`).
2. **Atomic Deduplication**:
   ```sql
   SELECT id, status, total_minor 
   FROM marketplace_orders 
   WHERE client_operation_id = $1 AND shop_id = $2;
   ```
   If a matching record exists, the server returns the existing order immediately with `HTTP 200/201` without re-executing order creation logic.
3. Tested in `tests/phase21/quotes-and-orders.test.ts` ("supports direct ordering with idempotency deduplication").

---

## 4. Separation from Authoritative Inventory & Ledgers

Marketplace orders represent commercial agreements and intent. They **do not directly alter physical inventory stock or customer credit balances**:
- When a marketplace order completes, receiving merchandise updates inventory strictly through the Phase 20 Procurement / Purchase Order event system (`inventory_movements` with authoritative reason code `PURCHASE_RECEIPT`).
- Financial settlements occur strictly through authoritative payment intents (Phase 5/17) and ledger entries (Domain A).
