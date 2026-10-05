# Financial metric definitions

Every money figure the app shows is computed on the server from the ledger (`ledger_transactions`) or from the account cache (`customer_accounts.balance_minor`), which the database keeps equal to the ledger at every commit. The browser never computes an authoritative figure. All amounts are integer centimes (MAD).

## Time

| Clock | Source | Used for |
|---|---|---|
| Authoritative transaction time | `posted_at` / `created_at`, set by PostgreSQL `now()` when the row is written | Ordering, day boundaries, reports, receipts |
| Device time | `client_recorded_at` (offline operations only, kept if plausible) | Shown as "Noté hors ligne le …" on the detail; never used for totals |
| Display timezone | The shop's `timezone` (default `Africa/Casablanca`) | Every date on screen, receipts and SMS |

A "day" is midnight to midnight in the shop timezone, computed by PostgreSQL (`date_trunc('day', now() at time zone tz)`), not by the phone.

## Account figures

| Figure | Definition |
|---|---|
| Balance ("doit", "Vous devez") | `customer_accounts.balance_minor` = sum of `effect_minor` of all posted ledger rows for the account. Never negative (decision D-11). |
| Credit limit | `credit_limit_minor`; `null` = no limit. |
| Available credit | `max(0, limit − balance)`; not shown when there is no limit. |
| Status | First match of: restricted (account suspended) → over limit (balance > limit) → overdue (owes and no payment for `overdueAfterDays`) → limit reached (balance = limit) → near limit (balance ≥ 80 % of limit) → settled (balance = 0) → owes. Always shown as a word plus an icon. |
| Latest payment | Most recent payment row of the account that has not been reversed. |

## Shop figures (merchant home, reports)

| Figure | Definition |
|---|---|
| Owed to you ("On vous doit") | Sum of positive account balances in the shop. Owner and manager only. |
| Customers owing | Number of accounts with balance > 0. |
| Credit given (period) | Sum of `amount_minor` of `credit` rows posted in the period **that have not been reversed**. A replacement created by a correction counts; the reversed original does not. |
| Collected (period) | Same rule for `payment` rows. |
| Cash sales (period) | Sum of `cash_sales` recorded in the period. Never touches an account. |
| Sales (period) | Cash sales + credit given. |
| Day net (Activité) | Per shop-timezone day: credits and payments still standing (corrected lines are shown struck through and not added). |
| Aging | Outstanding balances bucketed by the date of the last payment (or account creation): < 30, 30–60, > 60 days. An approximation until per-charge allocation exists. |
| Pending actions (home) | Disputes open or under review + customer messages that failed in the last 7 days. |

## Corrections

A correction appends a reversal row (exact opposite effect) and, for "wrong amount", a replacement row in the same database transaction. Between the two rows the stored `balance_after` can be below zero for that instant; that intermediate figure is never displayed (the next line carries the real balance) and the account balance itself is never negative.
