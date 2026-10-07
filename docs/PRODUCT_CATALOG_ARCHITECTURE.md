# Product catalog architecture (Phase 20 §6–§9)

## Model

- **Scope:** products belong to the organization (`merchant_id`); all its shops sell the same catalog. Composite FKs (`id, merchant_id`) bind every price, movement, supplier product and promotion to the same organization at the database level.
- **Identifiers:** SKU unique per organization, case-insensitive (`products_sku_uq` on `lower(sku)`); barcode unique per organization when present (partial index); supplier SKU unique per supplier (`supplier_products`). Nothing is assumed globally unique. QR on products: a QR containing the barcode/SKU is read by the same scanner.
- **Units:** `piece | pack | box | kg | g | l | ml | m`. Quantities everywhere are integer thousandths (`*_milli`); discrete units must be whole (service check). The unit cannot change once stock history exists.
- **Variants:** `variant_of` + `variant_label` (a variant is its own product with its own SKU, price and stock).
- **Tax:** `tax_rate_bp` (0–100 %). Prices are tax-inclusive; the tax contained is computed per line (half-up) and stored on the sale line. REQUIRES_LEGAL_REVIEW for invoicing rules.
- **Images:** `image_url`, https only (no upload pipeline built).

## Prices (centralized, versioned)

`product_prices` is insert-only (trigger). Columns: scope (organization when `shop_id` is null, else shop), kind (`regular` | `promo`, promo requires an end), `effective_from`, `effective_to`, reason, author.

`resolvePrices(db, shopId, productIds, at)` is the single resolver: **shop promo > shop regular > organization promo > organization regular**, latest effective version within a level. Used by checkout, quote, orders (priced at placement time) and search. No other code computes a product price.

Historical sales store `unit_price_minor`, `price_id`, `price_source` (`catalog | manual | open_item | device_offline`), discounts and tax on the line; a sale line can never be rewritten (trigger allows only `returned_qty_milli` to grow). VERIFIED: a price change after a sale leaves the old line unchanged.

## Promotions and discounts (§45–§46)

- Promotions: `percent_cart`, `amount_cart`, `percent_product`; window, shop or organization scope, minimum subtotal, usage limit (counter checked atomically at completion). The client sends a promotion **id**; values come from the server.
- Manual discounts (line or cart): `sale.discount` permission, capped by `max_manual_discount_bp` (platform 20 %, organization/shop may only lower it). Cart discounts are allocated to lines by largest remainder so lines always add up.
- A promotion and a manual discount cannot be combined on one sale.
- Every discount is recorded on its line (`discount_minor`, `discount_source`) and manual discounts are audited (`commerce.discount_applied`).

## Permissions

Create/edit products and shop prices: `catalog.manage` (manager). Organization prices and organization promotions: owner (`shop.settings`). Read/search: `catalog.read` (all staff).

## Search (§83)

Folded name prefix (any word), exact SKU (case-insensitive), exact barcode, category; ≤ 50 results; scoped by organization. MEASURED (PGlite, 10 000 products): search p50 46 ms / p95 59 ms; barcode lookup p50 11 ms / p95 20 ms (`docs/perf/phase20-commerce.json`).
