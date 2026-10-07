# POS architecture (Phase 20 §22–§25, §61–§64)

Screen: `/m/pos` (`src/features/commerce/Pos.tsx`), only when POS is activated and the role has `sale.create`.

## Flow — one primary action per step

1. **Cart:** search (name/SKU, server-side, ≤ 20 results), scan (BarcodeDetector where available) or type a code; quantity steppers for pieces, decimal entry for weighed goods; "item not in the catalog" (open item with a typed price). Totals come from `POST /api/m/commerce/sales/quote` — the browser never computes a price or total. → *Continue to payment*
2. **Payment:** optional customer (existing customer search, this shop only); Cash / Credit / Part cash–part credit (credit only with a customer and `credit.create`); drawer choice when several are open. → *Confirm sale*
3. **Receipt:** from `GET /sales/[id]/receipt`: merchant, shop, date, items, quantities, prices, total, VAT contained, cash, credit, balance after (the ledger row's own `balance_after`), receipt number. → *New sale*

## Barcode

Optional hardware/browser capability. Unsupported devices see "type the code or search" — never blocked (§24).

## Offline

The operation id is created once per sale attempt. If the request fails at the network level, the same id is queued as a `sale` operation (protocol 3) with the prices the cashier saw; the sync engine sends it later. Server rules at sync:
- same checkout path (`source = offline_sync`), so the same financial services and stock movements;
- the over-limit override is never applied from a queue; a refused credit returns the operation to the device as a **conflict** (kept on the device and server-side with its payload) — never silently dropped;
- a different device price is accepted (the sale happened) and raises an `offline_price_difference` alert for the manager;
- a customer created offline is resolved by its creation's operation id.

VERIFIED (`tests/phase20/offline.test.ts`): posted once with device time; lost answer + duplicate delivery + second device = one of each record; refused credit kept as conflict with nothing posted; dependency on an offline customer; negative stock accepted; protocol-2 devices cannot send `sale`.

Not built: browsing the catalog with no network (the cart needs the server quote; the queued fallback covers only a network failure at confirmation). Labelled PARTIALLY_IMPLEMENTED in the readiness report.

## Devices

The existing `sync_devices` registry (device, user, shop, app version, last seen, status, revoke) is the POS device registry (§63). A revoked device can no longer sync for that shop.

## Performance (MEASURED, PGlite, laptop)

Checkout with 3 lines: p50 57 ms, p95 94 ms (n = 400); quote is a subset of that. Not a production claim.
