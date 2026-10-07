# Inventory reconciliation (Phase 20 §13)

`inventoryReconciliation(db, { merchantId, shopId? })` in `src/server/commerce/inventory.ts`. Read-only. It **detects**; a person decides and records the correction as an ADJUSTMENT movement with a reason (`adjustStock`), which is itself audited.

| Finding | Detected when | Typical cause | Correction |
|---|---|---|---|
| `level_mismatch` | `stock_levels.on_hand_milli` ≠ Σ movements | Should be impossible (trigger); would mean tampering or a trigger disabled | Incident: investigate before any adjustment |
| `negative_stock` | on hand < 0 | Sold more than recorded (missing delivery, wrong opening count, offline sale) | Count the shelf; record the purchase or an adjustment |
| `missing_reference` | movement whose source (sale, return, receipt, transfer, count, order) does not exist | Data damage | Incident |
| `duplicate_movement` | > 1 movement of the same type for the same source and product | Should be impossible (operation ids) | Incident |
| `transfer_mismatch` | out ≠ sent, or in ≠ received, or received ≠ sent | Goods lost/damaged in transit, miscount | Decide: loss/damage at the source or a recount |
| `count_mismatch` | an approved count's adjustments ≠ its differences | Data damage | Incident |

Where it runs:
- Merchant: Stock screen banner ("Points to check"), `GET /api/m/commerce/stock/reconciliation` (`inventory.adjust`).
- Admin: `GET /api/admin/commerce/inventory/[merchantId]` (`commerce.view`), counts in `/admin/commerce`.

Evidence: VERIFIED by `tests/phase20/inventory.test.ts` (empty after mixed operations; exactly one `negative_stock` after an oversell; exactly one `transfer_mismatch` after a short receipt) and by the load test (0 findings after 420 sales and 30 returns, `docs/perf/phase20-commerce.json`).
