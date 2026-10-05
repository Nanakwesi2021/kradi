# KREDI MOROCCO — PRODUCT ANALYTICS & PRIVACY SPECIFICATION (PHASE 9)

## 1. Analytics Architecture & Privacy Principles

KREDI product analytics tracks operational funnel health, activation milestones, user friction, and system reliability **without compromising merchant or customer privacy**.

### Strict Privacy Invariants
1. **Zero Financial Payloads**: Analytics events **never** contain transaction amounts, current balances, bank account details, or customer credit limits.
2. **Zero Sensitive Auth Data**: Passwords, OTP codes, session tokens, JWTs, and biometric credentials are unconditionally stripped and filtered before recording.
3. **No Unnecessary PII**: Customer names and raw phone numbers are replaced by opaque identifiers (`merchant_id`, `customer_id`, `shop_id`).
4. **Authoritative Ledger Separation**: Analytics events are purely observational. **No financial balance or accounting metric is ever calculated from analytics events.** All balances and reports originate exclusively from `ledger_transactions` and `customer_accounts`.

---

## 2. Event Taxonomy

Events are categorized into standard lifecycle domains:

### 2.1 Authentication & Onboarding
- `signup_started`: Merchant initiates onboarding flow.
- `signup_completed`: Merchant account established with phone number verification.
- `otp_requested` / `otp_verified`: SMS OTP lifecycle events (timing and delivery health).
- `login_success` / `login_failure`: Session authentication metrics (anomalous failure rate detection).
- `shop_created`: First or additional shop entity configured with currency and location.
- `staff_added`: Additional clerk or manager invited to shop.

### 2.2 Customer Journey
- `customer_created`: Merchant registers new credit customer.
- `customer_invited`: SMS / QR invitation dispatched to customer.
- `customer_activated`: Customer first logs in or verifies balance via web portal.

### 2.3 Financial Operations (Telemetry Only)
- `credit_started` / `credit_posted` / `credit_failed`: Credit recording lifecycle with operation status and failure reason code.
- `payment_started` / `payment_posted` / `payment_failed` / `payment_verified`: Cash or digital repayment telemetry.

### 2.4 Offline & Synchronization
- `offline_mode_entered` / `offline_mode_exited`: Network connectivity transitions.
- `operation_queued`: Local mutation appended to IndexedDB offline queue.
- `sync_started` / `sync_completed` / `sync_failed`: Background sync lifecycle metrics.
- `conflict_detected`: Concurrency or limit violation caught during offline drain.

### 2.5 Notifications
- `notification_queued` / `notification_sent` / `notification_delivered` / `notification_failed`: SMS and WhatsApp channel delivery performance.

### 2.6 Merchant Support & Feedback
- `feedback_submitted`: Merchant submits in-app pilot feedback or NPS rating.
- `issue_reported`: Merchant reports an operational or sync issue with diagnostic bundle.

---

## 3. Whitelisted Event Properties

Only the following keys are permitted in `analytics_events.properties`:
- `merchant_id`, `shop_id`, `customer_id`, `user_id`, `cohort_id`
- `operation_id`, `transaction_id`, `reference_type`
- `status`, `reason`, `error_code`, `channel` (sms / whatsapp / in_app)
- `duration_ms`, `queue_depth`, `retry_count`, `conflict_type`
- `category`, `rating`, `platform`, `network_status`

Any attempt to log unapproved properties is dropped by the telemetry sanitization pipe (`src/server/domain/analytics.ts`).

---

## 4. Merchant Activation Funnel (6 Milestones)

A merchant is classified as **Activated** when all 6 operational milestones are achieved:

```
[ 1. Account Created ]
        │
        ▼
[ 2. Shop Configured ]
        │
        ▼
[ 3. First Customer Added ]
        │
        ▼
[ 4. First Credit Posted ]
        │
        ▼
[ 5. First Repayment Recorded ]
        │
        ▼
[ 6. First Successful Sync ]
        │
        ▼
★ FULLY ACTIVATED PILOT MERCHANT ★
```

### Funnel Conversion Tracking
Through the Admin Funnel API (`/api/admin/analytics/funnel`), the system monitors real-time conversion percentages across each milestone, identifying drop-offs (e.g., merchants who configure a shop but hesitate before recording their first credit).

---

## 5. Authoritative Financial Metrics API

Admin reporting pulls authoritative metrics directly from Postgres ledger tables:
- `totalCreditMinor`: Sum of credit entries in `ledger_transactions`.
- `totalRepaymentMinor`: Sum of payment entries in `ledger_transactions`.
- `netOutstandingMinor`: Total active accounts receivable across all merchants.
- `activeCreditCustomers`: Distinct customers with non-zero debit balance.
- `activeMerchantsWithCredit`: Distinct merchants with ledger activity in the selected window.
- `reversalCount`: Total compensating reversal transactions executed.
- `reconciliationExceptions`: Count of flagged discrepancies (target: 0).
