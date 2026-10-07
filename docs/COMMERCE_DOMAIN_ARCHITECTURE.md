# Commerce domain architecture (Phase 20)

Code: `src/server/commerce/*`. Migration: `drizzle/0019_phase20_commerce.sql`. Every commerce feature is OFF until three things are true: the platform flag (`commerce_os`, plus `commerce_enterprise` for procurement, orders and automation), the plan entitlement, and the merchant owner's own activation (`config.ts`).

## Domains and ownership (§3, §68)

| Domain | Module | Authority over | Writes | Never writes |
|---|---|---|---|---|
| Activation / configuration | `config.ts` | which features a merchant uses; org/shop settings below platform ceilings | `commerce_activations`, `commerce_settings` | anything else |
| Catalog | `catalog.ts` | products, categories, versioned prices, promotions | `products`, `product_prices` (insert-only), `promotions` | stock, sales, money |
| Inventory | `inventory.ts` | stock (movement history) | `inventory_movements` (only through `applyMovement`), counts, transfers, `reserved_milli` | `on_hand` directly (DB trigger refuses), money |
| Sales | `sales.ts` | what was sold, returns | `sales`, `sale_lines`, `sale_tenders`, `sale_returns` | `ledger_transactions`, `customer_accounts.balance_minor`, `cash_sales` (it **calls** the financial services) |
| Cash management | `cash.ts` | the drawer | `cash_registers`, `cash_sessions`, `cash_movements` | customer balances |
| Procurement | `procurement.ts` | suppliers, purchase orders, receipts | `suppliers`, `supplier_products`, `purchase_*` | the credit ledger (supplier money is a status) |
| Orders | `orders.ts` | intentions to buy, reservations | `orders`, `order_*`, `reserved_milli` | money (fulfilment goes through `checkout`) |
| CRM | `crm.ts` | tags, notes, segments, customer 360 | `customer_tags`, `customer_notes` | `customer_accounts` |
| Automation | `automation.ts` | triggers → tasks | `automations`, `automation_runs`, `commerce_tasks` | everything else |
| Intelligence | `recommendations.ts` | reorder estimates | `commerce_tasks` | orders, stock, money |
| Reports | `reports.ts` | read models | nothing (READ ONLY transactions) | — |
| Imports | `imports.ts` | products, suppliers, opening stock | via the domains above | ledger, balances, customers |
| Financial services (existing) | `domain/ledger.ts` | customer debt, cash takings | `ledger_transactions`, `cash_sales` | — |

A static test (`tests/phase20/security.test.ts`) fails if any commerce file writes a financial table or calls a money function other than `postCredit`, `recordCashSale` and `reverseTransaction` from `sales.ts`.

## Sale → money (§5, §20)

```
checkout ─┬─ priceCart (server prices, promotions, discounts)
          ├─ insert sale (confirmed) + lines
          ├─ credit part → postCredit()        ┐ financial services, inside the
          ├─ cash part   → recordCashSale()    ┘ sale's DB transaction (savepoint)
          ├─ stock       → applyMovement(SALE)
          └─ completed + SaleCompleted event (outbox) + audit
```
One transaction: a refusal anywhere (credit limit, inactive account, restricted merchant) rolls back the sale, its cash, its stock and its events (VERIFIED). The ledger keeps every one of its own controls: permission, row lock, limit and override rules, DB-verified chain, idempotency by operation id (`<sale op>:credit`, `<sale op>:cash`).

## Permissions (§72)

New permissions in the existing RBAC (`auth/permissions.ts`), no second system:

| Permission | staff | manager | owner |
|---|---|---|---|
| catalog.read, inventory.read, inventory.count, cash.operate, purchase.receive, order.manage, crm.notes | ✓ | ✓ | ✓ |
| catalog.manage (shop price), inventory.adjust, inventory.transfer, sale.return, sale.discount, cash.review, purchase.create | | ✓ | ✓ |
| purchase.approve, automation.manage, organization prices (`shop.settings`), activation | | | ✓ |

Admins: `commerce.view` (read-only overview) for platform, operations and support admins.

## Progressive disclosure (§2, §97)

The More tab shows "Products & sales" only when `commerce_os` is on for the shop; inside, only activated features appear; the customer page shows the CRM panel only when CRM is active. A shop that activates nothing sees exactly the pre-Phase-20 app (VERIFIED: commerce state all inactive; credit flow unchanged).

## Not built (by decision)

Card / wallet tenders at the POS (no verified source; Phase 21), customer import, bulk marketing messages from segments, staff shifts beyond cash sessions, seasonal forecasting, delivery-provider integrations (would go through the Phase 19 partner layer), PostgreSQL concurrency load test.
