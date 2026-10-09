# KREDI MOROCCO — PHASE 27: EXTERNAL PROVIDER OBSERVABILITY (SMS & PAYMENTS)

**Target Market:** Morocco  
**Execution Platform:** Antigravity  
**Document Identifier:** `PHASE_27_EXTERNAL_PROVIDER_MONITORING.md`  

---

## 1. Executive Summary & Verification Boundaries

KREDI integrates with two external service providers for Moroccan domestic operations:
1. **SMS Gateway:** Infobip Morocco (Transactional SMS & OTP delivery).
2. **Payment Gateway:** Payzone Morocco (Credit card checkout, callbacks, refunds, and bank settlement).

> [!IMPORTANT]
> **False Health Warning:** Responding with HTTP 200 on an API root does **NOT** indicate a healthy provider. Telemetry must track the full multi-stage state progression:
> $$\text{Request Accepted} \longrightarrow \text{In Processing} \longrightarrow \text{Terminal State (Delivered / Succeeded)} \longrightarrow \text{Reconciled}$$

---

## 2. SMS Gateway Observability (Infobip Morocco)

### 2.1 Multi-Stage Lifecycle Tracking
- **Stage 1 (Submission / Dispatch):** HTTP POST to Infobip REST API. Measured in `src/integrations/sms/infobip.ts`. Failure emits metric `sms.dispatch_failed`.
- **Stage 2 (Telco Handover):** Infobip hands message to Moroccan MNOs (Maroc Telecom, Orange, Inwi).
- **Stage 3 (Delivery Report / DLR):** Inbound webhook at `/api/webhooks/sms`. Updates `notifications.status` to `delivered` or `failed`.

### 2.2 SMS Telemetry & Alerting Thresholds

| Telemetry Signal | Source | Warning Threshold (P2) | Critical Alert (P1) | Automated Mitigation |
| :--- | :--- | :--- | :--- | :--- |
| **Dispatch Failure Rate** | `notifications` table (last 1h) | $> 5.0\%$ failed submissions | $> 15.0\%$ failed submissions | Trip SMS circuit breaker; fail over to secondary channel. |
| **Delivery Failure Rate** | DLR callbacks (last 1h) | $> 10.0\%$ undelivered | $> 25.0\%$ undelivered | Alert Infobip Morocco NOC; notify support of OTP delays. |
| **Provider Dispatch Timeout**| Client HTTP duration | p95 $> 3000\text{ ms}$ | p95 $> 6000\text{ ms}$ (timeout ceiling) | Enforce 10s request timeout; queue in outbox for retry. |
| **Prepaid Balance Depletion** | Infobip Account API | Balance $< 1,000\text{ MAD}$ | Balance $< 300\text{ MAD}$ | Send urgent finance notification; top up prepaid account. |
| **OTP Rate Limit Spikes** | Audit logs (`rate_limits`) | $> 50$ blocks in 10 mins | $> 200$ blocks in 10 mins | Cloudflare WAF bot challenge on `/api/auth/request-otp`. |
| **Total Channel Outage** | Health query (`platformHealth`)| $\ge 5$ fails, 0 ok in 1h | $\ge 20$ fails, 0 ok in 1h | Mark `notifications: CRITICAL`; alert on-call SRE. |

---

## 3. Payment Gateway Observability (Payzone Morocco)

### 3.1 Multi-Stage Payment State Progression

```text
[1. Initiated] (Merchant clicks Pay / Checkout initiated)
     ↓
[2. Gateway Redirect] (Customer redirected to Payzone Hosted Form)
     ↓
[3. Webhook Received] (Signed POST from Payzone to /api/webhooks/payments/payzone)
     • Verifies HMAC signature & timestamp freshness (300s window)
     • Verifies positive integer amounts & currency == 'MAD'
     ↓
[4. Ledger Posting] (Server locks customer account; posts double-entry transaction)
     • Atomic transition: status = 'succeeded', ledger_status = 'posted'
     ↓
[5. Settlement Reconciled] (Next day 04:00 UTC batch clearing)
     • Matches bank settlement file; updates reconciliation_runs
```

### 3.2 Payment Telemetry & Alerting Thresholds

| Telemetry Signal | Detection Mechanism | Normal Baseline | Warning Alert (P2) | Critical Alert (P1) | Escalation Action |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Initiation Errors** | `initiatePayment()` exceptions | $< 0.5\%$ errors | $> 2.0\%$ errors | $> 5.0\%$ errors | Inspect Payzone API status; enable cash checkout banner. |
| **Webhook Signature Rejection** | `/api/webhooks/payments/*` | 0 rejections | $\ge 5$ rejected in 1h | $\ge 20$ rejected in 1h | **Potential forgery attack.** Alert Security; inspect secret. |
| **Persistent Pending Payments**| Payments older than 15 mins | 0 stuck | $\ge 5$ pending payments | $\ge 25$ pending payments | Run expiry job; query Payzone order query API for final status. |
| **Unposted Successful Payments**| `status = 'succeeded'` but `ledger_status <> 'posted'` | 0 unposted | 1 payment $> 15\text{ mins}$ | Any payment $> 1\text{ hour}$ | **Immediate Sev-1.** Run payment posting recovery job. |
| **Settlement Discrepancies** | Daily reconciliation scan | 0 discrepancies | 1 minor discrepancy | $> 0$ critical discrepancies | Open `RCX-...` exception; freeze merchant payout release. |
| **Refund Reversal Gaps** | Completed refund with no reversal | 0 gaps | 1 refund $> 30\text{ mins}$ | 1 refund $> 1\text{ hour}$ | Inspect `payment_refunds`; post linked ledger reversal. |

---

## 4. Circuit Breakers & Graceful Degradation

Both SMS and Payment integrations are wrapped in resilience circuit breakers (`src/server/resilience/breaker.ts`):
1. **Trip Condition:** 5 consecutive connection errors or timeouts trip the circuit to `open`.
2. **Fast Fail:** Subsequent operations fast-fail immediately without network calls, preventing application worker starvation.
3. **Half-Open Probe:** After a 30-second cooldown window, a single probe request is attempted. If successful, the circuit resets to `closed`. If it fails, the circuit re-opens for another 30 seconds.
4. **Merchant UI Fallback:** When the payment circuit is open, merchant POS interfaces display:
   > *"Le paiement électronique est temporairement indisponible. Veuillez encaisser en espèces."* (Electronic payments temporarily unavailable; please accept cash.)
