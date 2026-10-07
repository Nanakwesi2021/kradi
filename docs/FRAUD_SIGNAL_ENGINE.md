# Fraud signal engine (Phase 18 §16–§18)

**Signals are not accusations.** The flow is always:

```text
SIGNAL (rule fires, review record)  →  INVESTIGATION (a person, with the evidence)  →  DECISION (existing audited workflow)
```

**Never:** `SIGNAL → automatic punishment`.
- No detector, and no review outcome, freezes, suspends, reverses, refunds, blocks a customer, or changes a balance or limit.
- The only route to any of those is the existing admin workflow (suspension with step-up and reason; correction with four-eyes), run by a person.

**Engine:** `src/server/intelligence/anomalies.ts`, `anomaly-rules/1` (Phase 12, extended in Phase 17). Each signal is a review record with:
- what happened;
- why it was flagged (rule and threshold);
- evidence (numbers);
- the next step for a person;
- severity, rule version, time, status, reviewer and review note.

Re-running never duplicates a record (dedupe key per rule, subject and window).

## Signals by area (§16, §18)

| Area | Rule | Window / threshold |
|---|---|---|
| Transaction velocity | `credit_burst` | ≥ 8 credits on one account in 1 h |
| Large transaction | `large_transaction` | ≥ 10× the shop's 90-day median and ≥ 500 MAD, with ≥ 20 rows of history |
| Abnormal reversals | `reversal_rate` | ≥ 25% of ≥ 12 transactions in 24 h |
| Repeated refunds | `refund_burst` | ≥ 3 refunds by one shop in 24 h |
| Repeated failed payments | `payment_retry_burst`, `payment_failure_rate` | ≥ 4 attempts per account per hour; failure rate up 1.5× and ≥ 20% |
| Duplicate / replayed requests | `duplicate_attempt_mismatch`, `duplicate_financial_requests` | same operation id with a different payload; ≥ 20 replays per shop per hour |
| Offline backdating | `offline_backdated` | synced > 7 days after recording |
| Webhook anomalies | `webhook_rejections` | ≥ 5 rejected (forged or stale) per hour |
| Settlement behaviour | `adjustment_volume`; reconciliation exceptions (Phase 17) | ≥ 3 manual adjustments per day; any critical/high exception |
| Authentication anomalies | `otp_failures`, `signup_burst` | ≥ 5 OTP failures per phone per hour; sign-ups ≥ 5× the hourly mean and ≥ 30 |
| Privilege / cross-scope probing | `admin_denials`, `cross_scope_attempts` | ≥ 5 per actor per hour |
| API abuse | Rate limits (Phase 16, per key, shop and person) + `cross_scope_attempts` | 429s are logged; the alert is in ALERTING_POLICY |
| Operations | `notification_failures`, `sync_refusals` | ≥ 10 per hour; ≥ 10 per shop per day |

**Not built, by decision:**

| Signal | Why not |
|---|---|
| Multiple devices per account | KREDI does not fingerprint customer devices. Staff devices are registered and revocable (Phase 13). A device-count signal for **staff** devices would need no new data, but there is no evidence yet that it matters: Phase 19 candidate |
| Location changes | No location data is collected (privacy). Collecting it needs a legal basis (law 09-08) |
| Suspicious integration activity beyond rate limits | API keys are per shop with scopes (Phase 16). Per-key behaviour baselines: Phase 19 |

## Risk scoring (§17)

**No fraud risk score is introduced.**
- Each signal stands on its own written rule. A combined score would add opacity without evidence that it detects more.
- No customer-facing score exists in any form.
- If one is ever introduced it must be internal, explainable (per-signal contributions), versioned in the registry, audited, time-stamped and scope-limited. It may never deny service without an approved policy and legal review (AI_GOVERNANCE.md, prohibited uses).

## Measured quality

- **Precision** comes only from reviews: `ruleFeedback` on the Intelligence page, shown once ≥ 10 reviews exist per rule.
- **No production precision or detection rate exists** (no production data): NOT_MEASURED.
- Each rule has a positive test (Phase 12 and 17 suites).
