# Commerce data model (Phase 20, migration 0019)

All tables are additive. `*_milli` = integer thousandths of a unit; `*_minor` = integer centimes (MAD only).

| Table | Key columns | Integrity |
|---|---|---|
| commerce_activations | merchant, feature, status, changed_by | unique (merchant, feature); closed feature list |
| commerce_settings | merchant, shop?, key, value | unique (merchant, shop, key); values ≤ platform (service) |
| product_categories | merchant, name | unique lower(name) per merchant |
| products | merchant, sku, barcode, name, unit, tax, cost, thresholds, variant | unique sku / barcode per merchant; unit, tax, https image CHECKs |
| product_prices | product, shop?, kind, price, effective window | **insert-only** trigger; FK (product, merchant), (shop, merchant) |
| promotions | kind, value, products, window, usage | value/kind CHECK; uses ≤ limit |
| stock_locations | merchant, shop, kind | one `shop` location per shop; FK (shop, merchant) |
| inventory_movements | location, product, type, qty, source, operation | **immutable**; sign CHECK per type; unique (location, operation); FKs bind location and product to the merchant |
| stock_levels | location, product, on_hand, reserved | on_hand written **only** by trigger; no delete |
| stock_counts / stock_count_lines | status, approval, expected/counted/difference | status CHECK |
| stock_transfers / stock_transfer_lines | from ≠ to, status, discrepancy | FKs (location, merchant) both sides |
| cash_registers / cash_sessions / cash_movements | float, counted, expected, variance, review | one open session per register; variance CHECK; movements **immutable** |
| sales | totals, tenders, status, op id, payload hash, credit tx | **no delete** trigger; total / tender / credit-needs-account CHECKs; unique (shop, op); FK (account, shop) |
| sale_lines | qty, price, price source, discount, tax, returned | **only returned qty may grow** (trigger); total CHECK |
| sale_tenders | method, amount, ledger tx / cash sale | **immutable**; link CHECK; unique per sale and method, per ledger row, per cash sale |
| sale_status_events | from, to, actor | **immutable** |
| sale_returns / sale_return_lines | split credit/cash, ledger reversal/replacement | **immutable**; split CHECK; unique (shop, op) |
| orders / order_lines / order_events | channel, status, sale | orders **no delete**; fulfilled ⇒ sale; events **immutable** |
| suppliers / supplier_products | name, lead time / supplier SKU, cost | unique name per merchant; unique supplier SKU |
| purchase_orders / lines / events / receipts | status, approval, payment status / received qty / discrepancies | orders **no delete**; approver ≠ creator when required (CHECK); events and receipts **immutable** |
| customer_tags / customer_notes | account (+ shop FK) | notes cannot be deleted (soft delete, audited) |
| automations / automation_runs / automation_cursors | trigger, action, status / dedupe | closed CHECK lists; runs **immutable** |
| commerce_tasks | kind, source, dedupe key | unique (shop, dedupe key) |
| commerce_imports | kind, rows, errors, duplicates, progress | unique file per shop and kind; progress CHECK |

Indexes for every scoped list and lookup (§82): products (merchant, name_search / sku / barcode / category), movements (location, product, time), sales (shop, time / account), orders (shop, status, time), purchase orders (shop, status, time), suppliers (merchant, name_search), events (created_at, id). All list endpoints are bounded (≤ 50–200 rows).

## Retention (§100)

| Data | Retention | Note |
|---|---|---|
| Sales, lines, tenders, returns | as financial records (DATA_RETENTION_POLICY.md) | linked to ledger rows |
| Inventory movements | as financial records | stock audit trail |
| Orders, purchase orders, receipts | as commercial records | REQUIRES_LEGAL_REVIEW (Moroccan commercial code) |
| Customer notes and tags | while the account exists; deleted notes kept hidden | included in the customer's export: NOT BUILT (Phase 19 export predates notes) |
| Automation runs, tasks | no purge job yet | NOT BUILT |
| Imports (rows) | no purge job yet | NOT BUILT |

Disabling a feature never deletes its data (VERIFIED).
