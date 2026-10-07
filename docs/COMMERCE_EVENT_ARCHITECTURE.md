# Commerce event architecture (Phase 20 §66–§67)

Commerce events go through the existing outbox (`emit()` → `domain_events`) in the **same transaction** as the change: an event exists if and only if the change committed. Envelope: id, type, schema version (1), shop (tenant), aggregate, correlation id (request), trace id, time. Payloads carry ids, amounts and counts; no names, phones or free text.

| Event | Aggregate | Emitted by |
|---|---|---|
| ProductCreated, ProductUpdated, PriceChanged | product | catalog |
| InventoryAdjusted | stock | manual movements, approved counts |
| StockTransferred | stock_transfer | send / receive |
| LowStockDetected | stock | daily scan (once per product per day) |
| SaleCompleted, SaleCancelled, SaleReturned | sale | sales |
| OrderCreated, OrderStatusChanged, OrderCompleted | order | orders |
| PurchaseOrderCreated, PurchaseOrderStatusChanged, PurchaseReceived | purchase_order | procurement |
| SupplierCreated | supplier | procurement |

A sale also produces the existing financial events from the financial services it calls (CreditPosted, BalanceUpdated, TransactionReversed…), in the same transaction.

Consumers: the automation engine (cursor). Commerce events are **not** in the public webhook allow-list (`WEBHOOK_EVENT_TYPES`): exposing them to integrations needs payload review and partner scopes (Phase 21). `CustomerCreated` remains the existing customer event (there is no `CustomerUpdated` event; customer edits are audited).

Idempotency: every producer is idempotent by operation id, so a retried request emits no second event.
