# Settlement architecture (Phase 17 §17–§21)

**Status: ARCHITECTURALLY_READY_NOT_ACTIVATED.** It works end to end against the sandbox provider, behind the `finance_infrastructure` flag (off by default). No real provider and no real money are connected. Activation requires a provider contract, legal review (FINANCIAL_REGULATORY_BOUNDARIES.md) and an approval recorded in the flag change.

## Principle

KREDI does **not** hold funds. In the model built here, the provider collects the customer's payment and pays the merchant out directly. A settlement batch is the **provider's report** of such a payout, imported and checked, never a number KREDI computes and asserts.

```text
Customer pays online ─▶ Provider ─▶ provider settlement report ─▶ settlement_batches (STB-…)
                                                              └▶ settlement_items  (one per payment/refund, with fee)
KREDI payment (verified) ◀─ matched by provider reference ─┘
Clearing journal: capture → fee → payout, per merchant (provider_receivable nets to 0)
```

## Records

| Table | Content | Guarantees |
|---|---|---|
| `settlement_batches` | provider, provider settlement ref (unique per provider), currency, settlement date, gross, fees, adjustments, net, item count, status, reconciliation status | `net = gross − fees + adjustments` (DB CHECK); MAD only; status and reconciliation status are closed sets |
| `settlement_items` | provider txn id, kind (payment/refund), payment, refund, merchant, shop, gross (refund negative), fee, net, expected fee, fee schedule id and version | `net = gross − fee`, sign by kind, fee ≥ 0 (CHECKs); immutable (trigger); unique (batch, provider txn id) |
| `settlement_adjustments` | provider-reported (part of the batch) or manual (explains a difference) | Manual: written reason ≥ 10 characters, evidence, idempotency key, four-eyes above `finance_adjustment_approval_threshold_minor` (default 0, so every manual adjustment needs approval), cap `finance_adjustment_max_minor` (50,000 MAD); posted as a balanced journal entry; **never edits the batch** |

## Import checks (in one transaction; any failure rolls back)

1. The report must be internally consistent: Σ items = gross and fees; gross − fees + adjustments = net; MAD. Otherwise it is **not imported** and a `settlement_total_mismatch` exception is opened.
2. Each item is linked to its KREDI payment (provider reference) and refund (refund reference), with merchant and shop taken from the payment, never from the report.
3. Each payment item's fee is compared with the versioned fee schedule in force at the payment's creation (`expected_fee_minor`, schedule id, version stored on the item).
4. The batch follows the state machine to the reported state (`created → pending → processing → settled`, or `failed`).
5. The import is idempotent (`idempotency_records`, key `provider:settlementRef`): re-importing returns the first result.

## States

| Machine | States |
|---|---|
| Settlement batch | `created → pending → processing → settled → reversed`; `failed → pending` (retry) |
| Batch reconciliation | `open → matched \| exception → resolved → closed` |

## Fees (§20–§21)

- One fee engine (`finance/fees.ts`):
  - `bps`, `fixed`, or `bps_plus_fixed`;
  - optional minimum and maximum;
  - half-up rounding on integer minor units (BigInt).
- Schedules are **versioned and immutable**. A DB trigger refuses edits and deletes except setting `effective_to` once.
- A new version closes the previous one at its start, which cannot be in the past.
- Settlement items keep the schedule id and version they were checked against, so history is never recalculated with today's prices.
- Fee types `platform`, `subscription`, `settlement` and `refund` exist in the model. **No KREDI fee is charged:** ARCHITECTURALLY_READY_NOT_ACTIVATED.
- Tax on fees: `tax_treatment = REQUIRES_LEGAL_REVIEW`. Never computed.

## Merchant payouts (§19)

**Not built, by decision:** no payout account, destination, schedule or batch tables exist. If KREDI ever initiates payouts (a regulated activity: see FINANCIAL_REGULATORY_BOUNDARIES.md), the design is:
- `payout_destinations`: provider token only (never raw bank details), verification status;
- `payout_batches`: with the same state machine as settlements;
- every payout posted to the clearing journal from `merchant_settled_funds`.

## Evidence

- The drill: one payment through capture, fee 1,100, payout 38,900, receivable 0 (`tests/phase17/drill.test.ts`).
- Fee mismatch, inconsistent report, rollback on a DB failure, and four-eyes adjustment are VERIFIED.
- PostgreSQL: one batch of about 2,000 items (see the Phase 17 report).
