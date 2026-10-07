# Returns architecture (Phase 20 §43–§44)

`returnSale` (`src/server/commerce/sales.ts`), permission `sale.return` (manager) — and, for the debt part, the ledger's own `tx.reverse` check.

## Amount

Per line: `line_total × returned qty ÷ sold qty` (half-up); the last units of a line take exactly what remains of the line total, so a line returned in several steps refunds exactly its total (VERIFIED: 3 × 1 unit of a discounted line = 2 900 = line total).

## Who gets what back

1. **Debt first.** Credit still owed on this sale (`credit_minor − credit already reduced by earlier returns`), bounded by the account's current balance (no prepaid credit, rule D-11).
2. **Cash for the rest** (recorded on the return; and as a `refund` movement when a drawer session is given).

The debt part is posted **by the ledger service**: `reverseTransaction(saleCredit, { reason: "sale_return", replacementAmountMinor: remaining })` — the sale's credit is reversed and, when part of it is still owed, replaced by a new credit for that remainder. The sale then points at the replacement (`credit_transaction_id`) for the next return. `sale_return` is an internal reason (like `provider_refund`): never accepted from the API.

| Case | Result (VERIFIED) |
|---|---|
| Credit sale, partial return | reversal + replacement; balance −returned |
| Credit sale, full return (second step) | reversal, no replacement; balance 0; status `returned` |
| Mixed 30 cash / 70 credit, customer since repaid 60 | return 50 → 10 off the debt (all that is owed), 40 cash |
| Cash sale | cash refund only; ledger untouched |
| Cashier | refused |
| Already fully returned | `INVALID_STATE` |

If the sale's credit was corrected by hand in the ledger meanwhile, the reversal is refused (`ALREADY_REVERSED`) and the return rolls back: a person resolves it.

## Stock

`restock = true`: RETURN movement. `restock = false`: RETURN then DAMAGE (both facts kept; stock unchanged).

## Records

`sale_returns` + `sale_return_lines` (immutable), links to the ledger reversal/replacement, `SaleReturned` event, audit. Idempotent per operation id.

## Known limits

- The customer is notified of the correction by the existing "operation corrected" message (no return-specific wording).
- "Today's sales" on the merchant home stays gross (cash refunds are not subtracted from `cash_sales`, which cannot be negative); the commerce sales report shows returns separately.
