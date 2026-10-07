# Phase 20: commerce OS readiness report

**Date:** 2026-10-06 · **Version:** 0.20.0 · **Migration:** 0019 (additive)

**Evidence labels:** VERIFIED (passing automated test) · MEASURED (recorded run, with environment) · MODELED (estimate) · UNVERIFIED (code reading only) · NOT_TESTED. Every measurement below is from PGlite (PostgreSQL 16 compiled to WASM, in-process, single-threaded) on one laptop: they are latencies and correctness checks, **not production capacity**.

## Executive summary

**Decision: GO to merge and deploy with `commerce_os` and `commerce_enterprise` OFF; GO for a supervised pilot of POS (cash + credit), stock, cash drawer and CRM with a small cohort once the scheduler runs the `commerce` job. NO-GO for card/wallet tenders (not built), for automated reordering (not built, by design), for enterprise features at scale before a PostgreSQL concurrency run, and for any claim of production capacity.**

None of the §106 NO-GO conditions holds:

| §106 condition | Status | Evidence |
|---|---|---|
| Commerce bypasses financial services | No: the sale calls `postCredit` / `recordCashSale` / `reverseTransaction`; static test forbids any other money write | VERIFIED |
| Inventory can silently change | No: movements immutable; `on_hand` writable only by trigger | VERIFIED |
| Sales can disappear | No: `sales`, `orders` and `purchase_orders` refuse DELETE (trigger); lines, tenders, status events and returns are immutable; refused sales leave nothing and are audited | VERIFIED |
| Duplicate sales / duplicate financial effects | No: idempotent by operation id at every layer; lost answer + duplicate delivery + second device = one of each | VERIFIED |
| Cross-shop / cross-organization access | No: composite FKs + session-scoped services; IDOR suite | VERIFIED |
| POS offline transactions lost | No: queued with the same id; refusals kept as conflicts with payload | VERIFIED |
| Returns corrupt balances | No: debt part through the ledger; balance never negative; Σ checks after load | VERIFIED |
| Purchase orders bypass authorization | No: four eyes above threshold (service + DB CHECK) | VERIFIED |
| AI executes unauthorized commerce actions | No: no AI commerce tool; automations/recommendations create tasks only | VERIFIED (static) |
| Large reports block transactional systems | Reports are READ ONLY, 5 s statement timeout, bounded periods/results; ledger latency unchanged when interleaved | MEASURED (PGlite cannot show contention) |
| No migration path | 0019 additive; tested on a Phase 19 database | VERIFIED |
| Critical security issue | None open | — |

## Existing commerce architecture (before)

PHASE_20_COMMERCE_OS_AUDIT.md: there was no product, stock, supplier, order or register model; a "sale" was an amount (cash sale) or a ledger credit with nothing linking them (C1–C11).

## Product catalog
Organization-scoped products, SKU/barcode unique per organization, weighed units in thousandths, variants, tax-inclusive VAT per line; insert-only versioned prices with a single resolver; promotions evaluated on the server; manual discounts capped and audited. PRODUCT_CATALOG_ARCHITECTURE.md. VERIFIED: server pricing, shop vs organization vs promo, historical price retained, line rewrite refused, caps, promotion usage limit, weighed rounding.

## Inventory
Immutable typed movements = truth; trigger-maintained cache; negative stock only from sales; counts with value-based review; transfers; reservations. INVENTORY_ARCHITECTURE.md, INVENTORY_RECONCILIATION.md. VERIFIED: §104 formula after mixed operations, direct writes refused, oversell reported, short transfer flagged, four-eyes count review.

## Sales
Sale / tenders / ledger / stock separated; one transaction; lifecycle validated; DB CHECKs for §105. SALES_ARCHITECTURE.md.

## POS
Three steps, server quote, scanner optional, offline fallback. POS_ARCHITECTURE.md. Browser rendering of the new screens: NOT_TESTED in a browser in this environment (compiled by `next build`, see gates).

## Orders
Channel-agnostic; confirmation reserves stock; fulfilment = checkout priced at placement. VERIFIED. Delivery-provider integrations: NOT BUILT (would use the Phase 19 partner layer).

## Returns
Debt first through `reverseTransaction` (reason `sale_return`), rest in cash; exact rounding over several returns. RETURNS_ARCHITECTURE.md. VERIFIED (credit, mixed after repayment, cash, permission, full/partial).

## Suppliers and procurement
SUPPLIER_ARCHITECTURE.md, PROCUREMENT_ARCHITECTURE.md. VERIFIED: lifecycle, threshold approval, four eyes, idempotent receiving, discrepancies, isolation.

## CRM
Tags, notes (blacklist wording refused and audited, soft delete), behaviour-only segments, customer 360 with role-filtered sections, data-subject export now includes notes/tags/purchases. VERIFIED. Bulk messaging to segments: NOT BUILT (marketing consent for shop→customer messages is not modelled).

## Staff
Existing RBAC extended with 16 commerce permissions (COMMERCE_DOMAIN_ARCHITECTURE.md). No new identity or role system. Staff shifts: the cash session is the shift; separate shift model NOT BUILT.

## Cash management
CASH_MANAGEMENT_ARCHITECTURE.md. VERIFIED: expected/counted/variance, review threshold, four eyes, closed session immutable.

## Automation
COMMERCE_AUTOMATION_ENGINE.md. VERIFIED: one run per event, tasks only, loop/depth/rate-limit guards, pause. UNVERIFIED: failure → FAILED after 5, retries (code reading).

## Integrations
No commerce resource is exposed to API keys, partners or webhooks yet (deliberate; payload and scope review needed). Imports: products, suppliers, opening stock (VERIFIED: preview, approval, chunked resumable idempotent processing, duplicates never overwritten). No ledger/balance/customer import exists.

## Offline
Sync protocol 3 (`sale`). VERIFIED (5 scenarios, see POS_ARCHITECTURE.md). PARTIALLY_IMPLEMENTED: the POS needs the network to build a cart (server quote); only a network failure at confirmation falls back to the queue. Long offline period: device time older than 7 days is replaced by server time by the existing ledger rule (UNVERIFIED for sales specifically).

## Financial integration and invariants (§103–§105)

| TEST | ENVIRONMENT | COMMAND | INPUT | EXPECTED | ACTUAL | RESULT |
|---|---|---|---|---|---|---|
| Sale → payment / credit / mixed; refused credit; idempotency | PGlite | `npx vitest run tests/phase20/sales.test.ts` | fixtures | ledger + cash rows exactly as tenders; nothing on refusal | 14/14 | VERIFIED |
| Return → refund / credit adjustment | PGlite | same file | credit, mixed (after repayment), cash | debt first; balance ≥ 0 | pass | VERIFIED |
| Invariants after load | PGlite | `PERF=1 npx vitest run tests/phase20/perf.test.ts` | 10 000 products, 420 sales (3 cashiers, 20 concurrent on one product/customer), 30 returns | 0 violations | bad totals 0, bad tenders 0, bad Σ lines 0; cash tenders 165 816 = cash rows 165 816; credit tenders 208 974 = ledger 208 974; return credit 2 736 = ledger 2 736; duplicate ledger ops 0; balance ≠ Σ ledger 0; inventory findings 0 | VERIFIED + MEASURED |

## Security

`tests/phase20/security.test.ts` (9 tests): static domain-boundary guards; AI/automation guards; IDOR across organizations for product, barcode, price, stock, movement history, sale, receipt, return, cash session, drawer movement; HTTP layer (session scope, unknown fields refused, CSRF); staff escalation (price, stock, return, discount, cash review, four eyes); suspended/restricted shops; admin read-only overview without customer data. VERIFIED.

## Privacy

Notes cannot become a blacklist (guard + audit + visible in the customer's own export); segments use behaviour in the shop only; customer 360 hides credit from roles without `totals.read`; admin views are counts. Retention for automation runs, tasks and import rows: NOT BUILT (COMMERCE_DATA_MODEL.md). REQUIRES_LEGAL_REVIEW: commercial record retention, VAT on receipts.

## Performance (MEASURED, `docs/perf/phase20-commerce.json`)

| Operation | n | p50 | p95 |
|---|---|---|---|
| Product search (10 000 products) | 40 | 46.3 ms | 59.2 ms |
| Barcode lookup | 40 | 11.2 ms | 19.7 ms |
| Checkout (3 lines; cash / credit / mixed) | 400 | 56.9 ms | 93.7 ms |
| Return | 30 | 43.9 ms | 51.0 ms |
| Stock list (200 rows) | 20 | 57.9 ms | 82.6 ms |
| Sales report (30 days) | 10 | 23.8 ms | 34.1 ms |
| Ledger credit alone / interleaved with reports | 30 / 30 | 11.9 / 12.4 ms | 14.1 / 17.4 ms |

## Load testing

MEASURED on PGlite only (above). PostgreSQL multi-connection load (concurrent POS devices, row-lock contention on hot products and accounts): NOT_TESTED. Low-end device / 3G rendering: NOT_TESTED.

## Migration

`tests/phase20/migration.test.ts`: Phase 19 database with customers at two shops, ledger, cash sales and sync history → 0019 applied in 448 ms (PGlite); identity, accounts, ledger, cash sales, sync history and shops identical; 0 rows in 16 commerce tables; no feature active. VERIFIED. Existing merchants keep their customer ids, balances and history; adopting POS starts with an opening-stock count or import.

## AI integration

Reorder estimates (`reorder-estimate/1`: deterministic, labelled "estimate", "insufficient data" below 3 sale days or 7 days of history; seasonality not modelled) and low-stock alerts; turning one into anything requires a person (task → procurement screen). No AI tool touches commerce. VERIFIED.

## Localization

All commerce strings in English, French and Darija (Arabic); i18n completeness tests pass (Arabic strings contain no untranslated Latin text except product/brand codes). Dates via the shared formatters, money via `Money` (`<bdi dir="ltr">`). Native-speaker review: NOT DONE.

## Accessibility

Visible labels on every field, `aria-live` cart and receipt, native buttons for touch targets, dialogs through the existing focus-trapping `Sheet`, status by text and badge (not colour alone). NOT_TESTED with a screen reader or automated audit in a browser.

## Findings

| Severity | Finding | Status |
|---|---|---|
| P0 | none | — |
| P1 | none | — |
| P2 | C2 sale had no object; C3 no return path for credit sales; C5 no cash-refund record; C6 non-cash POS tenders unverifiable; C11 no offline sale | C2, C3, C5, C11 fixed; C6 NOT BUILT (documented) |
| P2 | POS cart needs the network (offline cart building) | PARTIALLY_IMPLEMENTED |
| P2 | No PostgreSQL concurrency load for commerce | NOT_TESTED |
| P3 | C4 unused `adjustment` ledger type; C7 legacy free-text note; C10 activation record | C10 fixed; C4, C7 documented |
| P3 | Retention purges for automation runs, tasks, import rows | NOT BUILT |
| P3 | Automation failure/retry paths | UNVERIFIED |
| P3 | Merchant home "today's sales" stays gross of cash refunds | documented |

## Remaining risks

- Hot-row contention on one popular product's `stock_levels` row and one customer's account under many concurrent PostgreSQL connections (both are locked per operation) — needs the PostgreSQL run.
- Offline device prices: accepted by design, so a dishonest cashier could under-price offline; mitigated by the alert task, not prevented.
- Blacklist-wording guard is a list, not understanding: determined misuse in other words is possible (notes remain visible to managers and to the customer's export).
- Commerce strings need native review.

## Unverified areas

Browser rendering of the new screens and the barcode camera; screen-reader use; real devices and 3G; PostgreSQL concurrency; automation failure/retry; legal aspects (VAT on receipts, retention).

## Gates

| Gate | Command | Result |
|---|---|---|
| Types | `npx tsc --noEmit` | GATE_TSC |
| Lint | `npx eslint .` | GATE_LINT |
| Tests | `npx vitest run` | GATE_TESTS |
| Build | `npx next build` | GATE_BUILD |
| Bundle budget | `node scripts/check-bundle.mjs` | GATE_BUNDLE |

## GO / NO-GO

- **GO**: deploy 0.20.0 with commerce flags OFF; schedule the `commerce` job.
- **GO (supervised pilot)**: `commerce_os` for a few shops (POS cash + credit, stock, drawer, CRM), with daily review of `/admin/commerce`.
- **NO-GO**: card/wallet tenders, automated reorder, `commerce_enterprise` beyond pilot shops before a PostgreSQL concurrency run, publishing commerce events to webhooks/partners before payload review.

## Recommended Phase 21

1. PostgreSQL concurrency load for POS (many devices, hot products/accounts) and organization reports from read models.
2. Verified POS tenders (card terminal / wallet provider) through the Phase 5/17 payment infrastructure.
3. Offline catalog cache and offline cart pricing (with the same server re-check at sync).
4. Commerce webhooks and partner scopes (order intake from delivery partners) with reviewed payloads.
5. Retention jobs for commerce operational tables; customer-facing receipts for item-level sales.
6. Browser, accessibility and native-language review of all Phase 19–20 screens.
