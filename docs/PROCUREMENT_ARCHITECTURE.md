# Procurement architecture (Phase 20 §32–§34, §50, §76)

## Lifecycle

```
draft → submitted → approved → ordered → partially_received → received
draft | submitted | approved | ordered → cancelled (reason required)
```
Each transition: permission check, conditional update on the current status, `purchase_order_events` row (immutable), audit, outbox event.

## Approvals

- Threshold `po_approval_threshold_minor` (platform 5 000 MAD; an organization or shop may set a lower one, never a higher one — refused, not clamped).
- Total ≥ threshold → `approval_required`: approval by someone with `purchase.approve` who neither created nor submitted the order (service check + DB CHECK `approved_by <> created_by`).
- Below the threshold, a submitter who may approve is approved at submission: a small shop is not forced through a workflow (§34).
- Multi-step chains beyond "two people": NOT BUILT (no need identified).

## Receiving (§33)

`receivePurchaseOrder` (staff with `purchase.receive`), idempotent per operation id:
1. order must be `ordered` or `partially_received`;
2. quantities validated (whole units for discrete products);
3. a PURCHASE movement per received line (unit cost recorded);
4. discrepancies recorded on the receipt: `over` (more than ordered — accepted, the goods are there), `not_ordered` (not added to stock from this order);
5. status → `partially_received` or `received`.

VERIFIED: partial then full receipt, replay applied once, over-delivery recorded, other-organization orders NOT_FOUND, staff cannot create or approve, owner who created a large order cannot approve it.

## No automatic spending (§50)

Reorder suggestions and automations can only create tasks. There is no automatic purchase order and no supplier payment. Automated reorder: NOT BUILT (would need merchant activation, limits, supplier authorization and approval rules first).
