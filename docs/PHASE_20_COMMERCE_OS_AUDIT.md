# Phase 20: commerce OS audit

**Date:** 2026-10-06. **Scope:** the working tree (Phases 18 and 19 uncommitted on top of `398da93`). Read from the code, not from earlier reports.

## 1. What exists

| Area | Code | State |
|---|---|---|
| **Products / catalog** | — | **NOT BUILT.** No product, SKU, barcode, price or category table. `product_events` / `product_experiments` are *product analytics* (KREDI as a product), not merchandise |
| **Inventory** | — | **NOT BUILT** |
| **Sales** | `cash_sales` (amount, note, operation id), `ledger_transactions` type `credit` | A "sale" is an **amount** typed on the keypad (M06, decision D-01): cash → `cash_sales`; credit → ledger credit. No items, no quantities, no sale object linking the two |
| "Today's sales" | `domain/dashboard.ts` `periodTotals` | `cash_sales` + non-reversed credits in the shop's day |
| Payments | `payments`, `payment_attempts`, refunds (Phase 5/17) | Built for a **customer repaying a balance** online (provider). Not a POS tender: there is no card terminal integration |
| Credit ledger | `domain/ledger.ts` | Built, immutable, idempotent by `(shop, client_operation_id)`, row-locked, DB-verified chain. Corrections = reversal (+ optional replacement). Type `adjustment` exists in the enum and CHECK but **no code posts it** |
| Receipts | `domain/receipts.ts`, `receipt_links` | Per ledger transaction. No itemised receipt |
| Customers | `customers` (global person) + `customer_accounts` (per shop, `notes` ≤ 200 chars) | Built. One note field; no tags, segments or purchase history |
| CRM (Phase 11) | `merchant_crm_profiles`, `crm_tasks` | This is **KREDI's CRM of merchants** (customer success), not a merchant's CRM of their customers. Not reusable as merchant CRM |
| Staff | `staff_members` (owner / manager / staff per shop), `organization_members` (Phase 13) | Built. RBAC in `auth/permissions.ts` (17 permissions); org scope in `org/scope.ts` |
| Suppliers / purchasing | — | **NOT BUILT** |
| Orders | — | **NOT BUILT** |
| Cash register | — | **NOT BUILT** (cash sales have no register, session or count) |
| Automation | `intelligence/reminders.ts` (automated reminders), anomaly rules | Rules specific to reminders/anomalies; no general trigger → action engine |
| Entitlements | `org/entitlements.ts`, `subscription_plans.features` (jsonb, unused) | Limits for shops / regions / staff only. Billing collection NOT BUILT (Phase 17 F10): every merchant is on the implicit plan |
| Feature flags | `admin/flags.ts` (+ per-shop cohort targeting) | Built |
| Offline | `client/offline/*`, `domain/sync.ts` | Built for createCustomer, credit, payment, cashSale, reversal. Idempotent by operation id; refused operations kept with payload |
| Devices | `sync_devices` (device, user, shop, app version, last seen, status, revoke) | Built (Phase 6/13). Serves as the device registry |
| Events / outbox | `domain_events`, `emit()` | Built, shop-scoped, versioned |
| Integrations | API keys (Phase 14), webhooks, partners (Phase 19) | Built; no commerce resources exposed |
| AI | Phase 12/18 assistant, intelligence | Read-only, no commerce data |
| Reporting | `reporting/`, `org/reports.ts`, export jobs | Ledger-based; no sales-by-item, stock or procurement report |
| Admin | `/admin/*` | No commerce screens |

## 2. Findings

| # | Finding | Severity | Phase 20 action |
|---|---|---|---|
| C1 | No product, inventory, supplier, order or register model: the "commerce OS" is to be built, not consolidated | — (scope) | Build behind flags and per-merchant activation; small shops see nothing new until they activate |
| C2 | A sale has no object: cash and credit parts of one purchase are unrelated rows | P2 | `sales` + lines + tenders; the credit part is posted **by the ledger service**, the cash part **by the cash-sale service**, inside the sale's DB transaction |
| C3 | Credit-sale returns have no mechanism other than a manual correction | P2 | Returns call `reverseTransaction` (reversal + replacement) with internal reason `sale_return`, like `provider_refund` |
| C4 | `adjustment` ledger type exists with no producer or UI handling (notifications, receipts, rows, sync) | P3 | **Not used** by commerce (would need every consumer updated). Documented |
| C5 | `cash_sales` cannot be negative; cash refunds have nowhere to go | P2 | Cash refunds are recorded in the commerce domain (`sale_refunds`) and in the cash register; "today's sales" on the dashboard stays gross (documented) |
| C6 | POS non-cash tenders (card, wallet) have no verified source | P2 | **Not built**: POS accepts cash and credit only. Card/wallet tenders need a terminal or provider integration (Phase 21) |
| C7 | `customer_accounts.notes` is free text with no audit of reads and could carry a blacklist | P3 | Structured, audited notes with a closed category list and a server-side blocklist of blacklist wording; the single legacy note stays |
| C8 | `subscription_plans.features` is unused | — | Becomes the plan entitlement list for commerce features (no second entitlement system) |
| C9 | Phase 11 "CRM" is about merchants, not a shop's customers | — | Merchant CRM extensions live on `customer_accounts` (tags, notes, segments), never on `merchant_crm_profiles` |
| C10 | No per-merchant feature activation record | P3 | `commerce_activations` (explicit, reversible, audited; deactivation keeps data) |
| C11 | Offline protocol has no sale operation | P2 | New sync kind `sale` (protocol 3), idempotent by sale operation id; a refused sale stays on the device as a conflict (never dropped) |

## 3. Unsafe coupling to avoid (rules for this phase)

1. **No commerce code writes `ledger_transactions`, `customer_accounts.balance_minor` or `cash_sales` directly.** Only `postCredit`, `reverseTransaction`, `recordCashSale` (financial services) do. A static test enforces it.
2. **Inventory never touches money; money never touches inventory.**
3. **Stock is never overwritten**: every change is an `inventory_movements` row; `stock_levels` is a cache written in the same transaction.
4. **Prices are resolved on the server** from `product_prices`; the client sends product ids and quantities. Promotions are referenced by id and evaluated on the server.
5. **AI and automations produce recommendations and tasks only**: no action in the automation catalogue spends money, changes stock, prices, limits or the ledger.

## 4. UX complexity

The merchant app today has four tabs (home, carnet, activity, more). Commerce screens appear **only** when the merchant owner activates a feature and the plan includes it, and only for roles with the permission. A shop that activates nothing sees exactly what it sees today (VERIFIED by test).

## 5. Security gaps found by reading

None in existing code relevant to commerce: there is no commerce surface yet. New surfaces are scoped by `ctx.shop.id` / `ctx.shop.merchantId` from the session, never from the request (same rule as the ledger).
