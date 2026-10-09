# PHASE 25: PAYMENT GATEWAY INTEGRATION & FINANCIAL TRANSACTION VERIFICATION
## PAYMENT OPERATIONS & INCIDENT RESPONSE RUNBOOK

**Target Market:** Morocco  
**Primary Currency:** MAD (Moroccan Dirham)  
**Primary Gateway Provider:** Payzone (Vantage Payment Systems)  
**Audience:** Site Reliability Engineers (SRE), Finance Operations, On-Call Engineers  
**Status:** Canonical Operational Runbook  

---

## 1. Operational Observability & Core Metrics

KREDI emits structured metrics and logs for all payment operations.

### Key Metrics Monitored:
| Metric | Description | Target / SLO | Alert Threshold |
|---|---|---|---|
| `payments.initiated_total` | Total payments initiated by customers. | N/A | > 200% spike in 5m (potential bot) |
| `payments.succeeded_total` | Successful payments confirmed by provider. | > 85% conversion | < 60% conversion over 1h |
| `payments.failed_total` | Payments rejected by provider/bank. | < 15% | > 30% over 15m |
| `webhook_rejected` | Webhooks rejected due to bad signature/stale. | 0 | > 5 per minute (attack / secret rotation) |
| `webhook_duplicates` | Webhooks deduplicated by event ID. | < 5% | > 20% (provider retry loop) |
| `payment_needs_review` | Payments flagged for manual review. | 0 | > 0 (Immediate P1 alert) |
| `finance_payment_postings_recovered`| Payments recovered by background sweep. | Near 0 | > 10 in 1h (indicates worker instability) |
| `reconciliation_mismatches` | Differences found during daily reconciliation.| 0 | > 0 (Immediate P2 alert) |

---

## 2. Standard Operating Procedures (SOPs)

### SOP-1: Investigating `payment.needs_review` Alerts
**Trigger:** Log event `payment.needs_review` with `alert: true`.  
**Common Causes:**
1. `ledger_refused:AMOUNT_EXCEEDS_BALANCE`: Customer paid cash in person while online checkout was in progress.
2. `amount_mismatch`: Provider callback claimed a different amount than KREDI recorded.
3. `duplicate_capture`: Two attempts succeeded on the same payment.

**Resolution Steps:**
1. Open Admin Portal ─▶ Payments ─▶ Needs Review.
2. Inspect payment ID and audit trail:
   ```bash
   SELECT * FROM payments WHERE id = '<payment_id>';
   SELECT * FROM payment_events WHERE payment_id = '<payment_id>' ORDER BY created_at ASC;
   ```
3. If customer already settled in cash:
   - Contact merchant and customer.
   - Execute authorized refund through Admin Portal (`refundPayment`) to return funds to customer's card.
4. If amount mismatch occurred:
   - Check Payzone Merchant Extranet using `providerReference`.
   - Contact Payzone support if gateway reported incorrect transaction parameters.

---

### SOP-2: Handling Payzone Gateway Outages
**Trigger:** Sentry / Prometheus alert `circuit_breaker_open:payments:payzone`.  
**Symptoms:** Customers experience `PAYMENT_PROVIDER_ERROR` or pending payment timeouts.

**Procedure:**
1. Verify Payzone status page and regional network status in Morocco (Maroc Telecom / Inwi / Orange transit).
2. Check internal application latency:
   ```bash
   SELECT AVG(processing_ms) FROM payment_webhooks WHERE created_at > NOW() - INTERVAL '15 minutes';
   ```
3. If outage is confirmed with Payzone:
   - Notify customer support to advise users to utilize in-store cash repayment.
   - Do **NOT** manually cancel pending payments; allow the 30-minute TTL and recovery sweeps to handle pending transactions safely upon gateway restoration.
4. When gateway recovers:
   - Run manual expiry and recovery sweep:
     ```typescript
     await expireStalePayments(db);
     await recoverUnpostedPayments(db);
     ```

---

### SOP-3: Webhook Signature Failure Storm
**Trigger:** `webhook_rejected` rate > 10/min.  
**Procedure:**
1. Check webhook reject reasons in database:
   ```sql
   SELECT reject_reason, COUNT(*) 
   FROM payment_webhooks 
   WHERE created_at > NOW() - INTERVAL '30 minutes' 
   GROUP BY reject_reason;
   ```
2. If `reject_reason = 'stale'`:
   - Check NTP clock synchronization on KREDI app servers (`ntpstat` / `chrony`).
   - If server clock drifted by > 300 seconds, synchronize server time immediately.
3. If `reject_reason = 'bad_signature'`:
   - Verify if Payzone rotated their webhook signing key.
   - Check environment secret configuration `PAYZONE_WEBHOOK_SECRET`.
4. If requests originate from unauthorized IP ranges with random bodies:
   - Engage Cloudflare WAF rate limiting on `/api/webhooks/payments/*`.

---

## 3. Daily Finance Runbook (Reconciliation)

At 02:00 UTC daily, the scheduled finance worker runs:
1. `expireStalePayments()`: Expires abandoned sessions.
2. `recoverUnpostedPayments()`: Recovers any disconnected postings.
3. `processOpenRefunds()`: Drives pending refunds forward.
4. `reconcilePayments()`: Reconciles all payments against Payzone status and ledger rows.
5. `runPaymentReconciliation()`: Ingests Payzone settlement batch files and generates daily balancing report.
