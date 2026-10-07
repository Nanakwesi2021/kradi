# Sales architecture (Phase 20 §17–§21, §103, §105)

## Separation

| Concern | Record | Owner |
|---|---|---|
| What was sold | `sales`, `sale_lines` | commerce |
| How it was paid | `sale_tenders` → `cash_sales` row / ledger credit row | financial services |
| Deferred payment | `ledger_transactions` (credit) | credit ledger |
| Stock | `inventory_movements` (SALE) | inventory |

`sale_tenders` links each tender to the record the financial service wrote (unique, immutable). A sale holds no balance.

## Lifecycle

```
draft → confirmed → completed → partially_returned → returned
draft | confirmed → cancelled
```
Transitions are validated in code (`SALE_TRANSITIONS`) and by a conditional UPDATE on the current status; every transition is in `sale_status_events` (immutable). A completed sale is never cancelled: it is returned (which goes back through the ledger). Drafts are parked carts (priced, no money, no stock).

## Tenders supported

| Tender | Recorded by | Status |
|---|---|---|
| Cash | `recordCashSale` (+ cash drawer movement when a session is chosen) | BUILT |
| Credit | `postCredit` (limit, override rules, lock, chain) | BUILT |
| Mixed cash + credit | both, same transaction | BUILT |
| Card / mobile wallet / transfer at the counter | — | NOT BUILT: no verified source (needs a terminal or provider integration) |

## Invariants

Database CHECKs: `total = subtotal − discount`; once completed `cash + credit = total`; credit requires a customer; per line `total = gross − discount`; `returned ≤ total`; returned quantity ≤ sold quantity.

VERIFIED after load (420 sales, 30 returns): 0 sales violating total, tender or Σ lines; Σ cash tenders = Σ linked `cash_sales` (165 816); Σ credit tenders = Σ linked ledger credits (208 974); Σ return credit reductions = Σ ledger reversals − replacements (2 736); 0 duplicate ledger operation ids; every account balance = Σ its ledger effects.

## Idempotency

`(shop, client_operation_id)` unique; a payload hash makes a reuse with another cart `IDEMPOTENCY_MISMATCH`. Financial calls use derived operation ids (`<op>:credit`, `<op>:cash`), movements `sale:<id>:<product>`. VERIFIED: retry, duplicate delivery and a second device produce one sale, one credit, one cash sale, one movement.

## Rejections

A refused sale leaves no row; the refusal is audited (`commerce.sale_rejected`, code only).
