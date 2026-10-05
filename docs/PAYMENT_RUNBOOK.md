# Payment runbook (Phase 16 §34, §58)

**Status:** no production payment provider is configured. Online payment is NOT CONFIGURED, and in-shop cash payments go straight to the ledger. This runbook applies from the first provider integration. The sandbox validates the mechanics.

## The rule

KREDI keeps the **internal payment state** (`payments.status`, a state machine recorded in `payment_events`) apart from the **external provider state** (`getPayment`, verified webhooks). A payment becomes `succeeded`, and is posted to the ledger once (`payments_ledger_tx_uq`), **only** on a verified provider state: a signed, fresh webhook or a provider status read. A provider call that "returned without error" never means paid.

## Resilience built in

| Situation | Behaviour | Test |
|---|---|---|
| Provider timeout on create (15 s, `KREDI_PROVIDER_TIMEOUT_MS`) | Attempt `failed: provider_error`; customer can retry (new attempt, new idempotency key); nothing posted | `phase16/reliability` › payment provider timeout |
| Provider outage | Circuit `payments:<provider>` opens after 5 consecutive failures, fails fast for 30 s, then one probe | same |
| Delayed webhook | Payment stays pending; the `notifications` job checks the provider before expiring it | `phase5/payments` |
| Duplicate webhook | Event id de-duplicated; the state machine ignores repeats | `phase5/payments` |
| Webhook for a payment KREDI considered failed | `needs_review`, never silently posted | `phase5/payments` |
| Reversed/refunded at provider | Refund → reversal ledger row (one per payment) | `phase5/payments` |
| Unknown status | Stays pending/processing; reconciliation reports it | `phase5/payments`, payment reconciliation |

## Symptoms → diagnosis → action

| Symptom | Diagnosis | Safe action | Dangerous action |
|---|---|---|---|
| Circuit open / failure ratio high | Deep health `payments`, `providers`; provider status page; logs `payment.provider_error` | Announce degraded payments on the status page; customers pay in shop | Raising the timeout; disabling the circuit |
| `needs_review` payments | `GET /api/admin/payments?…`, `/api/admin/payments/:id` (attempts, events, webhooks) | Compare with the provider dashboard; run `POST /api/admin/payments/reconcile` | Posting to the ledger by hand: **never** |
| Customer says "paid but balance unchanged" | Payment by reference; provider status; integrity `payment_not_posted` | If the provider says succeeded and KREDI does not: reconciliation re-reads the provider state and posts once | Telling the merchant to record a cash payment as well (double effect) |
| Duplicate charge at provider | Provider dashboard; KREDI attempts/idempotency keys | Refund through the provider; the refund webhook creates the reversal | — |

**Escalation:** financial operations for any money discrepancy, and provider support for provider-side faults.

**Verification:**
- reconciliation finds nothing open;
- integrity is clean (`payment_ledger_mismatch`, `payment_not_posted`);
- the failure ratio is back under 10%.
