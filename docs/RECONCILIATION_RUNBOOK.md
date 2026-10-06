# Reconciliation runbook (Phase 17)

**Audience:** finance operations (`finance_admin` role).
**Screen:** `/admin/finance` → Reconciliation / Exceptions.
**Engine:** RECONCILIATION_ENGINE.md.

> **The rule:** an exception is a question, not a bug to make disappear.
> - Never edit a payment, refund, ledger row, settlement or journal entry to make a run match. The database refuses most such edits, and the rest are forbidden.
> - Corrections go through their own audited flows: reversal, refund, adjustment.

## Daily (about 10 minutes)

1. Open **Finance → Overview**. Check:
   - yesterday's run per provider: `matched`, or `exception` with a count;
   - open exceptions by severity;
   - delayed settlements.
2. If yesterday's run is missing, check the `finance` job on **Health → Jobs**. The flag must be on, and the job must have run in the last 30 minutes. Run it manually if needed:
   ```text
   POST /api/admin/finance/reconciliation  {"windowStart": "<yesterday>T00:00:00Z", "windowEnd": "<today>T00:00:00Z"}
   ```
   It is idempotent for a window that already has a run.
3. Work exceptions by severity: **critical → high → medium**. Take one (`investigating`, assign yourself).

## Exception playbook

| Type | First check | Usual cause | Action |
|---|---|---|---|
| `missing_at_provider` (critical) | Money trace for the payment. Did the provider ever confirm (`payment_events`)? | Statement not yet complete (late import), or a payment KREDI marked paid wrongly | Re-import tomorrow's statement. If it is still missing, ask the provider. If the provider never captured, escalate to engineering (P1): a verified payment without a capture means verification failed |
| `missing_in_kredi` (high) | Provider reference in `payment_attempts`? | Capture for an attempt KREDI expired, or a capture outside KREDI | Ask the provider. If the customer really paid, resolve with a recorded payment through the normal flow (a new ledger row) and cite it |
| `status_mismatch` (critical) | KREDI status vs provider status | Webhook lost and expiry ran first | Re-verify (`getPayment`). If the provider captured, engineering decides whether to recover. **Never set the status by hand** |
| `amount_mismatch` / `currency_mismatch` (critical) | Both amounts in the exception | Provider-side partial capture, or a bug | Escalate: engineering + provider |
| `duplicate_provider_txn` (critical) | Both statement lines | Provider double capture | Ask the provider for a refund of the duplicate. Resolve citing their reference |
| `ledger_missing` (high) | `payments.ledger_status` | Crash between verification and posting | Usually fixed automatically by `recoverUnpostedPayments` within 15 minutes. Resolve once posted |
| `unexpected_refund` / `unexpected_reversal` (critical) | Provider dashboard | Chargeback or refund made at the provider directly | Record it with the merchant (dispute or correction). Resolve citing the provider case |
| `refund_mismatch` (critical) | Refund row vs statement | — | Escalate |
| `settlement_total_mismatch` (critical) | The raw report in the exception detail | Provider report inconsistent | Report **not imported**. Ask the provider for a corrected report, then import it (Settlements → Import) |
| `fee_mismatch` (medium) | Expected fee and schedule version vs charged | Schedule not updated after a contract change, or a provider error | If the contract changed, add a new fee schedule version (effective from now) and resolve, citing the contract. Otherwise claim from the provider. **Never edit the old schedule** |
| `delayed_settlement` (medium) | Payment age | Provider delay or weekend | Wait one more cycle. Above 7 days, ask the provider |

## Closing an exception

- **Resolve** (the cause is explained and fixed elsewhere) or **waive** (accepted with no further action). Both need a written resolution of at least 10 characters that cites evidence (provider case, ticket, journal reference).
- A **waiver** above `finance_waiver_approval_threshold_minor` (default 1,000 MAD) creates an approval. A **different** finance admin decides it under **Approvals**. You cannot approve your own request.
- **Escalate** when engineering or the provider must act. Escalated exceptions stay open and visible.
- A run becomes `resolved` when its last exception is closed. Close the run (**Close run**) as the day's sign-off.

## Do not

- Delete an exception (the database refuses it).
- Waive a critical exception without a provider or engineering answer.
- Re-run a window to "clear" exceptions. Re-running adds nothing, because exceptions are deduplicated.
- Paste card numbers, OTPs or credentials into a resolution. Resolutions are audited and kept.
