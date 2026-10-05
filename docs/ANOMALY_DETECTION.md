# Anomaly detection (Phase 12 §12–§15, §21, §25–§26)

Rule set `anomaly-rules/1` in `src/server/intelligence/anomalies.ts` (thresholds in `THRESHOLDS`). Each finding stores **what happened, why it was flagged, the supporting data, and the next step**, plus severity and detector version. A finding is a review record: no detector and no review outcome changes money, accounts, merchants or access.

| Rule | Category | Window | Threshold | Severity |
|---|---|---|---|---|
| `large_transaction` | transaction | 1 h | ≥ 10× the shop's 90-day median, ≥ 500 MAD, ≥ 20 rows of history | low (medium at ≥ 50×) |
| `credit_burst` | transaction | 1 h | ≥ 8 credits on one account | low |
| `reversal_rate` | transaction | 24 h | ≥ 25 % reversals with ≥ 12 rows | medium |
| `duplicate_attempt_mismatch` | transaction | 24 h | idempotency key reused with another payload | high |
| `otp_failures` | security | 1 h | ≥ 5 failed codes for one phone (phone masked; hashed dedupe key) | medium (high at ≥ 15) |
| `signup_burst` | security | 1 h | ≥ 30 and ≥ 5× the 7-day hourly mean | medium |
| `admin_denials` | security | 1 h | ≥ 5 refusals for one admin | high |
| `cross_scope_attempts` (Phase 13) | security | 1 h | ≥ 5 refused cross-organization / cross-shop requests (`org.denied`, `sync.shop_mismatch`) by one person | high |
| `webhook_rejections` | security | 1 h | ≥ 5 rejected webhooks per provider | high |
| `payment_failure_rate` | payments | 24 h vs 7 d | ≥ 10 completed, ≥ 20 % failed, ≥ 1.5× baseline | medium (high ≥ 50 %) |
| `reconciliation_<kind>` | reconciliation | 24 h | any mismatch finding | critical for amount/currency/missing ledger, else high |
| `notification_failures` | operations | 1 h | ≥ 10 failed per channel | medium |
| `sync_refusals` | operations | 24 h | ≥ 10 refused per shop | medium |

Severity scale: informational, low, medium, high, critical. A severity is a triage order, not a fraud verdict.

## Workflow (§13)

Detect → store with evidence (`dedupe_key` unique: re-runs do not duplicate) → shown in the Intelligence Center (and as "unusual activity" to the merchant for transaction rules) → an admin with `intelligence.review` records `confirmed`, `dismissed`, `false_positive`, `escalated` or `resolved` with a reason (audited) → any real action uses the existing workflows.

Transitions: open → confirmed / dismissed / false_positive / escalated; escalated → confirmed / dismissed / false_positive / resolved; confirmed → resolved / escalated. Dismissed, false positive and resolved are final.

## Runs

`POST /api/internal/intelligence` (scheduler, every 15 min, bearer `KREDI_CRON_SECRET`) and "Run detection now" in the admin (audited `intelligence.detection_run`). Flag `anomaly_detection` (platform). A failing detector is logged and skipped.

## Feedback (§56)

`ruleFeedback` reports per rule: total, reviewed, confirmed, false positives, dismissed, open, and precision only when ≥ 10 reviewed. Thresholds change only by a reviewed code change; nothing retrains or self-tunes.
