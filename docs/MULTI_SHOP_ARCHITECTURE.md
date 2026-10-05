# Multi-shop architecture (Phase 13)

## Isolation per shop (unchanged, verified)

Each shop keeps its own staff, customer accounts, ledger, receipts, devices, sync records and settings. A person who is a customer of shops A and B has **two accounts** (one `customers` row, two `customer_accounts` rows); they are never merged, and shop B sees nothing of A (balance, history, name A used, receipts, QR). Tests: `tests/phase13/security.test.ts › a customer of shop A is invisible from shop B`, `financial-offline.test.ts › cross-shop ledger isolation`.

## Adding a shop

`POST /api/org/:orgId/shops` (`org.manage_shops`, plan limit). The creator gets an `owner` staff membership in the new shop. Optional `copyRulesFrom` copies **operational rules only** (time zone, default limit, overdue days, over-limit rule, notifications, max transaction) — an explicit one-time copy, not inheritance. No customers, balances or devices are copied.

## Shop switcher and active shop

- `GET /api/me/shops`: own active memberships only.
- `POST /api/me/active-shop`: membership checked; stored on the **server-side session** (`sessions.active_shop_id`); audited `shop.switched`.
- `loadMerchantContext` uses the active shop only while the membership is active; otherwise the oldest membership (single-shop merchants: unchanged behaviour).
- UI: the shop name in the home header becomes a switcher only with ≥ 2 shops; a "Switch shop" row in More. Switching reloads the page so all client state follows the shop.

## Offline across shops (§35–§39)

- The device queue is keyed by `userId:shopId` (Phase 6); the engine now sends `shopId` with every sync and status request.
- Server (`requireSyncShop`): `shopId` ≠ session's shop → `FORBIDDEN shop_context` (audited `sync.shop_mismatch`); missing `shopId` for a person with several shops → refused (never guessed); a revoked device → `FORBIDDEN device_revoked`. Nothing is applied in any of these cases.
- Client: `shop_context` / `device_revoked` → operations stay **queued** (not conflicts, not discarded); the page reloads to the session's shop.
- Device scope: `sync_devices (device_id, user_id, shop_id)` + `status active|revoked`. Moving a device to another shop is a new scope (new row); the old one is revoked on transfer/removal. Re-granting a shop (invitation, transfer) reactivates that person's devices for that shop, audited `org.device_reactivated`; their queued operations are then re-evaluated under current authorization like any sync.
- Tested: three devices across two shops, stale context, transfer with a pending queue (`financial-offline.test.ts`).

## Staff transfer and offboarding

See AUTHORIZATION_SCOPE_MODEL.md › Revocation. History is never rewritten: ledger rows keep `created_by` (a user id) and `shop_id`; audit rows are immutable.
