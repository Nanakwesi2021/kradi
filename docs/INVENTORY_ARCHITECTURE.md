# Inventory architecture (Phase 20 §10–§16, §85)

## Source of truth

`inventory_movements` is authoritative and immutable (trigger). Each row: location, product, type, signed `qty_milli`, unit cost, source (`sale | sale_return | purchase_receipt | transfer | stock_count | manual | import | order`) and source id, operation id (unique per location: idempotency), actor, device, time.

| Type | Sign | Produced by |
|---|---|---|
| OPENING_BALANCE | + | manual (once per product and location, before any other movement), import |
| PURCHASE | + | purchase receipt |
| SALE | − | checkout |
| RETURN | + | sale return |
| TRANSFER_OUT / TRANSFER_IN | − / + | transfer send / receive |
| DAMAGE, LOSS | − | manual, non-resellable return |
| ADJUSTMENT | ± | manual (manager, reason), approved stock count |

The sign is a CHECK constraint.

```
current stock = opening + purchases + transfers in − sales − transfers out − loss/damage ± adjustments + returns
```

`stock_levels` (location, product, `on_hand_milli`, `reserved_milli`) is a cache. A trigger applies every movement insert to it; a second trigger refuses any other change to `on_hand_milli` (direct UPDATE, INSERT with non-zero stock, DELETE). VERIFIED: direct writes rejected; the cache equals the formula after mixed operations and after a 420-sale load.

## Negative stock

A **sale** may take stock below zero (a sale that happened is never refused because the count was wrong — including offline sales replayed later). Every other decrease is refused below zero (`INSUFFICIENT_STOCK`), checked with the level row locked. Negative levels are reported by reconciliation and by the "below zero" filter; never silently corrected.

## Locations (multi-shop, §15)

`stock_locations`: one `shop` location per shop (created on first use) and optional `warehouse` locations attached to a shop of the same organization. Staff operate the locations of their shop; transfers may target any active location of the same organization (composite FKs make cross-organization rows impossible). VERIFIED: another organization's location is NOT_FOUND.

## Transfers

`draft → sent → received`, `draft → cancelled`. Send writes TRANSFER_OUT (refused below zero); receive (destination staff, `purchase.receive`) writes TRANSFER_IN for what actually arrived. A difference marks `discrepancy` and is reported (`transfer_mismatch`); it is never corrected automatically. A sent transfer cannot be cancelled (goods are in transit).

## Counts (§14)

Open → lines (`counted_milli`) → submit: expected quantity snapshotted, difference computed and valued at cost. Review required when a line's value difference ≥ `count_approval_value_minor` (platform 200 MAD) or the counter cannot adjust. Approval (another person when review was required) writes ADJUSTMENT movements (`count:<id>:<product>`); rejection writes nothing. VERIFIED.

## Reservations

Orders confirmed/preparing/ready reserve stock (`reserved_milli`, never `on_hand`); fulfilment or cancellation releases it. Available = on hand − reserved.

## Offline (§16)

Offline sales carry their operation id; movements are keyed `sale:<saleId>:<productId>`, so a replay can never move stock twice. Manual adjustments are online only (they need a reason reviewed by a manager); no offline inventory operation is dropped because none exists other than the sale.

## Alerts (§47)

Per-product thresholds (`low_stock_milli`, `overstock_milli`). The `commerce` job raises one `low_stock` alert task per product per day and emits `LowStockDetected` (automation trigger). Expiry tracking: NOT BUILT (no lot/expiry model).

## Feature switch

Inventory off: no movements are written by sales (documented, deliberate: no half-tracking), screens hidden, history kept. VERIFIED.
