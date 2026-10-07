# Commerce operations runbook (Phase 20)

## Activation order (nothing is on today)

1. Apply migration `0019_phase20_commerce.sql` (additive; tested on a Phase 19 database: identity, accounts, ledger, cash sales and sync history identical, no commerce row created, 448 ms on PGlite).
2. Decide the implicit-plan features (`commerce_implicit_plan_features`, default `pos,inventory,crm,cash`) and assign plans with `features` for enterprise merchants (procurement, orders, automation).
3. Turn on `commerce_os` for a pilot cohort or shops (flag is shop/cohort-scoped). Owners then activate features themselves.
4. Watch `/admin/commerce` daily for the first weeks: rejected sales, offline price differences, negative stock, cash variances.
5. `commerce_enterprise` only for merchants on a plan that includes it.
6. Schedule the `commerce` job every 5 min: `POST /api/internal/jobs/commerce` (Bearer `KREDI_CRON_SECRET`).

## Kill switches

| Switch | Effect | Keeps |
|---|---|---|
| `commerce_os` off (platform or shop) | commerce screens and APIs refuse (`feature_not_active`); the job skips | every sale, movement, order, note; credit and payments unaffected |
| `commerce_enterprise` off | procurement, orders, automation refuse | their records |
| Owner deactivates a feature | same, for that merchant | records |
| Pause an automation | no more runs | history |

## Daily checks

- Job `commerce` succeeded (admin health page, job runs): steps imports, lowStock, automations.
- `/admin/commerce` exceptions all explained.
- Integrity checks (existing) green: a commerce sale's credit is a normal ledger row.

## Common questions

| Question | Where to look | Answer |
|---|---|---|
| "The sale is not in the customer's account" | sale detail → tenders | Only the credit part is in the account; the cash part is a cash sale. A refused credit means no sale at all (audit `commerce.sale_rejected`) |
| "Stock is wrong" | Stock → product history | Every change has a movement, actor, reason. Fix with a count or an adjustment with a reason — never by editing data |
| "Stock is negative" | reconciliation | Sales were recorded before the delivery/opening stock. Record the purchase or count |
| "The drawer is short" | cash session | Expected comes from movements; the variance is kept. A manager reviews with a note |
| "Offline sale at another price" | task `offline_price_difference` | The sale stands at the price shown; decide with the cashier |
| "A return was refused" | error code | `ALREADY_REVERSED`: the sale's credit was corrected by hand in the ledger — handle the refund manually; `INVALID_STATE`: already fully returned |
| "Import stuck" | `commerce_imports.processed_rows` | The job resumes it; each chunk commits with its progress |
| "Automation failed" | `/admin/commerce` failed automations, `automation_runs.error` | Fix the cause, then the owner resumes it |

## Never

- Write to `inventory_movements`, `stock_levels.on_hand_milli`, `sale_*`, `cash_movements`, `product_prices` by hand (triggers refuse most of it; the rest breaks the audit trail).
- "Fix" a variance, a negative stock or a price by editing rows.
- Use an admin account to sell, return or adjust for a merchant.
