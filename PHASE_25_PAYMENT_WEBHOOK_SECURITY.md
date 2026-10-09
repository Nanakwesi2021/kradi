# PHASE 25: PAYMENT GATEWAY INTEGRATION & FINANCIAL TRANSACTION VERIFICATION
## PAYMENT WEBHOOK & CALLBACK SECURITY SPECIFICATION

**Execution Platform:** Antigravity  
**Target Market:** Morocco  
**Gateway Provider:** Payzone / CMI  
**Status:** Mandatory Production Security Boundary  

---

## 1. Threat Model & Security Principles

Payment webhooks are external HTTP requests dispatched over the public internet to notify KREDI of transaction events. Webhooks operate outside user sessions and CSRF protections; therefore, **cryptographic authentication and structural validation form the sole trust perimeter**.

### Primary Threats Mitigated:
1. **Webhook Forgery:** An attacker sending fake payment success callbacks to trigger free credit clearance or order fulfillment.
2. **Replay Attacks:** An attacker capturing a valid historical webhook and resubmitting it later to trigger duplicate balance credits.
3. **Out-of-Order Delivery:** Network delays causing an earlier `pending` or `failed` event to arrive after a `succeeded` event.
4. **Amount & Currency Tampering:** A callback claiming success for an altered amount (e.g., 10.00 MAD instead of 1,000.00 MAD) or a foreign currency.
5. **Replay Storms / Denial of Service:** Flooding the webhook endpoint with duplicate or oversized requests.

---

## 2. Cryptographic Signature Authentication

### 2.1 Header Format & Parsing
Payzone webhooks include the `X-Payzone-Signature` header:
```http
POST /api/webhooks/payments/payzone HTTP/1.1
Host: api.kredi.ma
Content-Type: application/json
X-Payzone-Signature: t=1728511200,v1=9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
Content-Length: 284
```

### 2.2 Verification Algorithm
1. Extract `t` (Unix timestamp in seconds) and `v1` (hexadecimal HMAC-SHA256 signature).
2. Validate that `t` is a valid positive integer.
3. Calculate expected signature:
   $$\text{Expected} = \text{HMAC-SHA256}(\text{PAYZONE\_WEBHOOK\_SECRET}, t \mathbin{\Vert} "." \mathbin{\Vert} \text{rawBody})$$
4. Execute constant-time comparison:
   ```typescript
   if (!safeEqual(expected, v1)) {
     return { ok: false, reason: "bad_signature" };
   }
   ```
5. Reject requests with missing or invalid signatures with HTTP 401 Unauthorized.

### 2.3 Replay Prevention & Freshness Window
To eliminate replay attacks, KREDI enforces a strict freshness tolerance window:
$$\vert \text{now} - t \vert \le 300\text{ seconds (5 minutes)}$$
If the timestamp deviates by more than 300 seconds, the webhook is rejected with:
```json
{ "status": 401, "outcome": "rejected", "reason": "stale" }
```

---

## 3. Deduplication & Idempotent Processing

Every incoming webhook is deduplicated using the database uniqueness constraint on `(provider, provider_event_id)` in the `payment_webhooks` table:

```sql
INSERT INTO payment_webhooks (
  provider, provider_event_id, signature_valid, outcome, provider_reference, ...
) VALUES (...)
ON CONFLICT (provider, provider_event_id) DO NOTHING
RETURNING id;
```

### Invariant Outcomes:
- **First Delivery:** Insert succeeds, returns row `id`, proceeds to state evaluation, returns HTTP 200 `{ outcome: "accepted" }`.
- **Duplicate Delivery:** Insert returns no rows (conflict caught). Returns HTTP 200 `{ outcome: "duplicate" }` immediately without invoking domain services or ledger posting.
- **Why HTTP 200 on Duplicate?** Returning 200 signals to Payzone that the message was successfully received, stopping unnecessary provider retry storms.

---

## 4. Authoritative Re-Verification (Double-Check Rule)

A valid webhook signature is necessary, but **not sufficient**, to mark a payment successful. KREDI treats the signed webhook payload merely as an operational trigger.

### The Re-Verification Flow:
1. Webhook indicates `status === 'succeeded'`.
2. KREDI verifies that `event.currency === payment.currency` and `event.amountMinor === payment.amountMinor`.
3. If amounts or currencies mismatch:
   - Payment is flagged for immediate security review: `payments.ledger_status = 'needs_review'`.
   - Reason recorded: `amount_mismatch` or `currency_mismatch`.
   - Webhook processing stops; no ledger posting occurs.
4. KREDI initiates a synchronous, out-of-band server-to-server inquiry to Payzone:
   ```typescript
   const truth = await provider.getPayment(ev.reference);
   ```
5. Only if the authoritative `truth.status === 'succeeded'` does KREDI advance the payment state machine and call `recordPayment()`.

---

## 5. Out-of-Order & State Machine Protection

Callbacks may arrive out of order due to network re-routing.

### Protections:
1. `canTransitionPayment(from, to)` forbids regression (e.g., `succeeded` cannot transition to `pending`, `failed`, or `cancelled`).
2. Conditional SQL update:
   ```sql
   UPDATE payments
   SET status = :to, updated_at = NOW()
   WHERE id = :paymentId AND status = :from;
   ```
   If a delayed `failed` event arrives after the payment was already marked `succeeded`, the update matches 0 rows and is safely discarded without corrupting state.

---

## 6. Privacy & Audit Trails

1. **Zero Cardholder Data in Logs:** Primary Account Numbers (PAN), CVVs, and 3D-Secure tokens are never logged or stored.
2. **Audit Logging:** Every rejected, stale, malformed, or processed webhook creates an immutable entry in `audit_logs` and `payment_events`.
3. **Correlation Tracking:** Processing duration (`processing_ms`) and provider event identifiers are captured for latency observability.
