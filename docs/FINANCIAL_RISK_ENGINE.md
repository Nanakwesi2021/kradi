# Financial risk engine (Phase 17 §29–§31, §33; Phase 18)

> **Phase 18:**
> - Signals by area, and the decision not to add a combined fraud score: [FRAUD_SIGNAL_ENGINE.md](FRAUD_SIGNAL_ENGINE.md).
> - Reconciliation work-queue priority (`recon-priority/1`) and candidate matches (read-only): `src/server/finance/assist.ts`, Finance → Work queue.
> - Repayment-delay estimates are internal and in SHADOW. They are never used for limits or credit decisions.

Risk signals are **evidence for people**, produced by the deterministic Phase 12 detector (`src/server/intelligence/anomalies.ts`, `anomaly-rules/1`). They never block a customer, change a limit, reverse a transaction, or score a person.
- No public credit score exists.
- No customer is denied credit by an opaque model.
- Credit limits are set by the merchant only (§31).

## Signals

| Rule | Window | Threshold | Category / severity | Phase |
|---|---|---|---|---|
| `large_transaction` | 1 h vs 90-day shop median | ≥ 10× median and ≥ 500 MAD | transaction / low–medium | 12 |
| `credit_burst` | 1 h | ≥ 8 credits on one account | transaction | 12 |
| `reversal_rate` | 24 h | ≥ 25% of ≥ 12 transactions | transaction / medium | 12 |
| `duplicate_attempt_mismatch` | 24 h | same operation id reused with a different payload | transaction | 12 |
| `webhook_rejections` | 1 h | ≥ 5 rejected (forged/stale) webhooks | payments | 12 |
| `payment_failure_rate` | 24 h vs 7 days | failure rate up 1.5× and ≥ 20% | payments | 12 |
| `reconciliation_*` | — | Phase 5 payment reconciliation mismatches | reconciliation | 12 |
| **`refund_burst`** | 24 h | ≥ 3 refunds by one shop | payments / medium | **17** |
| **`payment_retry_burst`** | 1 h | ≥ 4 payment attempts on one customer account (velocity, card testing) | payments / low | **17** |
| **`adjustment_volume`** | 24 h | ≥ 3 manual settlement adjustments platform-wide | reconciliation / high | **17** |
| **`duplicate_financial_requests`** | 1 h | ≥ 20 replays (same operation id) for one shop: retry storm | transaction / low | **17** |
| **`offline_backdated`** | 24 h | operations synced > 7 days after recording | transaction / low | **17** |
| Reconciliation exceptions (critical/high) | — | any | — | **17** (alert hook, RECONCILIATION_ENGINE.md) |
| `otp_failures`, `signup_burst`, `admin_denials`, `cross_scope_attempts` | 1 h | various | security | 12–13 |

**Not built** (they need data KREDI does not collect today):
- device-change and IP anomalies: no device fingerprint or IP history is stored;
- API abuse signals beyond rate limits (Phase 16, `rate_limit_counters`).

## AI boundary (§68)

- **AI may:** explain reports, summarise exceptions, suggest possible matches for a person, and explain provider errors.
- **AI may not:** post, reverse, refund, settle, adjust, approve, or change fees or limits. No such tool exists in the catalogue (`AI_TOOLS` is read-only plus `propose_payment`, which the merchant confirms through the normal endpoint). VERIFIED by `tests/phase17/security.test.ts`.

## Offline money safety (§32–§33)

| Control | State |
|---|---|
| Device identity | Device id on every operation; revoked devices refused at sync (Phase 13) |
| Actor identity | Session required at sync; the actor's **current** role and permissions are checked per operation |
| Organization / shop | Batch shop must equal the session's active shop; otherwise kept queued |
| Customer, type, amount, currency, timestamp, idempotency key | Validated per operation (strict schema, MAD only, amount limits, plausible client time, unique operation id per shop) |
| Merchant suspension | Credits refused while suspended or restricted; payments allowed (debt can only go down) |
| Offline duration | **No hard maximum, by decision.** Authority is re-checked at sync, so a device never carries authority with it, and refusing a genuine old sale would lose a real record. Phase 17 adds the `offline_backdated` signal (> 7 days) for review |
| Offline amount limit | Shop `max_transaction_minor` and credit limits apply at sync like online |

## Financial limits (§28)

| Limit | Where | Default |
|---|---|---|
| Per-transaction amount (credit, payment) | `shops.max_transaction_minor` | 10,000 MAD |
| Online payment amount | Capped at the customer's balance (server re-reads) | balance |
| Refund amount | Full amount of the verified payment, once (one live refund per payment) | payment |
| Manual settlement adjustment | `finance_adjustment_max_minor`; four-eyes above `finance_adjustment_approval_threshold_minor` | 50,000 MAD; 0 |
| Exception waiver | four-eyes above `finance_waiver_approval_threshold_minor` | 1,000 MAD |
| Financial mutation rate | Per person 300 writes/min; per API key 120/min, per shop 600/min (Phase 16) | — |
| Daily financial volume cap | **Not implemented** (would block legitimate trade; volume is monitored instead) | — |

All limits are server-side. Settings change only through `configuration.update` with step-up, and the audit records before and after values.
