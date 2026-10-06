# Treasury architecture (Phase 17 §23–§25)

## Current position, stated plainly

**KREDI holds no customer or merchant funds and has no treasury.**
- No bank account, wallet, float, reserve or provider balance belongs to KREDI in this system.
- The platform therefore shows **no cash position**: a cash or treasury balance would imply funds KREDI does not hold.

## What exists that a treasury would build on

| Need | What exists | Status |
|---|---|---|
| Expected settlements (what providers owe merchants) | Clearing journal `provider_receivable` per merchant and provider: captures − refunds − fees − payouts | Built (sandbox), flag-gated |
| Actual settlements | `settlement_batches` / `settlement_items` from provider reports | Built (sandbox), flag-gated |
| Fees | `provider_fees` journal account; versioned `fee_schedules` | Built |
| Settlement differences | `settlement_adjustments` (four-eyes) + `settlement_adjustments` journal account | Built |
| Period discipline | `accounting_periods`: open → closing → closed; postings into a closing or closed month refused by a DB trigger; close evidence (trial balance, entry count, no open high/critical exceptions) | Built |
| Platform revenue | `platform_revenue` account | Exists, unused (no KREDI fee, no billing collection) |
| Reserves | — | Not designed: only relevant if KREDI held funds |
| Provider balance reconciliation (§24) | Design below | NOT BUILT (no provider balance API) |

## Provider balance reconciliation (design, §24)

When a provider exposes a balance API (adapter method `getBalance`, not yet in the contract), the daily `finance` job compares three numbers per provider and merchant:

```text
expected   = Σ provider_receivable (clearing journal)          KREDI's derivation
reported   = provider balance API                               the provider's statement of what it holds for the merchant
settled    = Σ settlement_items.net for batches not yet paid    in transit
```

Any difference beyond zero becomes a `reconciliation_exceptions` row of a new type `provider_balance_mismatch` (critical). It is never corrected by a posting: the investigation decides whether the provider, the import or KREDI is wrong, and a correction is a reversal plus a new entry.

## If KREDI ever holds funds

This is a regulated activity, out of scope until approved (FINANCIAL_REGULATORY_BOUNDARIES.md). The additions would be:
- platform-owned accounts (`kredi_bank:<bank>`, `customer_funds_safeguarded`, `reserve`) in the same journal, with owner type `platform`;
- daily bank-statement import, reconciled like provider statements;
- a safeguarding check: Σ funds held for merchants ≤ safeguarded bank balance (a critical alert if not).

None of these accounts are created now, so no balance can suggest KREDI holds money.

## Periods (§25, §50)

- Periods apply to the **clearing journal only**. The merchant credit ledger is never closed (no business need; it is a running record of debt).
- **Closing:**
  1. `start_close` moves the period to `closing`, which immediately blocks new postings into that month;
  2. `close` verifies the trial balance is balanced and that no high or critical exception from that period is open;
  3. `close` stores the evidence (totals, entry count) and moves the period to `closed`.
- Corrections after closing go into the open period as reversal entries.
- A closed period cannot reopen (state machine). A closing period can reopen.

Tested: `tests/phase17/finance.test.ts` › period close.
