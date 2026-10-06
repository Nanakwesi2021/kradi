# Settlement runbook (Phase 17)

**Audience:** finance operations.
**Screen:** `/admin/finance` → Settlements.
**Architecture:** SETTLEMENT_ARCHITECTURE.md.
**Status:** sandbox only, flag `finance_infrastructure`.

## Daily

1. The `finance` job imports the last 3 days of settlement reports (idempotent). Check **Settlements** for new batches (`STB-…`):
   - **status:** `settled`, `pending` or `failed`;
   - **reconciliation:** `matched` or `exception`.
2. For a batch with `exception`, open it. The exceptions are listed under the batch: `fee_mismatch`, `missing_in_kredi`, `amount_mismatch`. Work them as in RECONCILIATION_RUNBOOK.md.
3. Manual import, for example after a provider re-sends a corrected report:
   ```text
   POST /api/admin/finance/settlements/import  {"from": "YYYY-MM-DD", "to": "YYYY-MM-DD"}
   ```
   An already-imported settlement reference returns its first result and is never imported twice.

## A settlement differs from what it should be

1. **Report inconsistent** (`settlement_total_mismatch`): it was not imported. Get a corrected report from the provider.
2. **Report consistent, but the money received differs** (bank statement vs `net`): that is between the merchant and the provider. KREDI records it with a **manual adjustment**:
   - Settlements → the batch's row → **Request adjustment** (choose the merchant and the direction);
   - an amount (the direction says whether the provider owes more or less);
   - a reason of at least 10 characters and evidence (provider case or email reference);
   - a unique idempotency key (the form generates one; a retry with the same key never doubles).
   - Every manual adjustment needs a **second finance admin** (threshold 0 by default). The cap is `finance_adjustment_max_minor` (50,000 MAD).
   - On approval, a balanced journal entry is posted (`settlement_adjustments` ↔ `provider_receivable`). The batch itself is never changed.
3. **If an approval fails** (for example, the period is `closing`), it shows `failed` with the error. Re-request in the open period.
4. **If an approval is stuck** in `executing` after a crash, the `finance` job recovers it within 15 minutes. After 1 hour, the integrity check `approval_stuck_executing` raises a high finding. Escalate to engineering.

## Month end (periods)

1. After the last settlement of the month is imported and its exceptions are worked: **Periods → Close or reopen a month** → *Start close* (a month can only be closed after it has ended). This immediately blocks new postings dated in that month.
2. **Close.**
   - This refuses if the trial balance is unbalanced, or if a high or critical exception from the month is still open.
   - The stored evidence is the totals and the entry count.
3. Something found after closing goes into the open month as a reversal or adjustment. A closed period cannot reopen.
4. A period in `closing` can be reopened if the close was premature.

## Never

- Change a fee schedule to make a fee match. Add a new version from today.
- Treat a `pending` batch as money received.
- Promise a merchant a payout date. KREDI does not pay out; the provider does.
