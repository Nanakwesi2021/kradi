# KREDI MOROCCO — SUPPORT RUNBOOK & CASE MANAGEMENT (PHASE 9)

## 1. Purpose & Guiding Principles

This runbook defines the support operations workflow for KREDI Morocco during the controlled pilot and production rollout.

### Cardinal Rule of Financial Support
**SUPPORT AGENTS MUST NEVER DIRECTLY MUTATE FINANCIAL BALANCES, DELETE TRANSACTIONS, OR SILENTLY PATCH DATABASE RECORDS.**
Any balance discrepancy or correction must be executed exclusively via approved, audited compensating reversal workflows (`/api/m/credits/reverse` or admin-assisted reversal with dual authorization).

---

## 2. In-App Feedback & Merchant Case Intake

Merchants can submit support requests or feedback directly through the mobile interface (`POST /api/m/feedback`).

### Diagnostic Metadata (Zero-Leakage Capture)
When an issue is reported, the client automatically attaches safe diagnostic context:
- `app_version` (e.g. `0.9.0-pilot`)
- `platform` (`ios` | `android` | `web`)
- `device_type` (e.g. `Samsung Galaxy A12`, `Redmi 9A`, `iPhone 11`)
- `os_version` (e.g. `Android 11`, `iOS 16.4`)
- `network_status` (`online` | `offline` | `poor`)
- `last_sync_at` (ISO timestamp)
- `session_id` (Opaque UUID)
- `relevant_operation_id` (UUIDv7 of failed or conflicting operation)

**Prohibited Data**: Passwords, OTP codes, auth tokens, debit card details, customer national ID (CIN) numbers, or unredacted phone numbers are never included in diagnostic metadata.

---

## 3. Support Case Lifecycle & SLAs

Cases are managed in the Admin Support console with 6 standard statuses:
`OPEN` -> `TRIAGED` -> `IN_PROGRESS` -> `WAITING_FOR_MERCHANT` -> `RESOLVED` -> `CLOSED`

### Priority & SLA Matrix

| Priority | Description | Example Issue | First Response SLA | Target Resolution SLA |
| :--- | :--- | :--- | :--- | :--- |
| **P0 - Urgent** | Total service disruption, inability to record transactions, data loss risk. | Merchant cannot post credits or app crashes on launch across cohort. | **< 15 minutes** | **< 2 hours** |
| **P1 - High** | Financial discrepancy query, payment failure, offline sync failing repeatedly. | Offline queue fails to drain with repeated HTTP 500 error; duplicate transaction suspected. | **< 30 minutes** | **< 6 hours** |
| **P2 - Normal** | Single customer invitation issue, notification delay, minor UI bug. | Customer SMS not received; QR code fails to scan on low-resolution camera. | **< 2 hours** | **< 24 hours** |
| **P3 - Low** | General feedback, cosmetic layout glitch, feature request. | Request for receipt printing via Bluetooth printer; Darija phrasing suggestion. | **< 4 hours** | **< 72 hours** |

---

## 4. Merchant Health Monitoring

Support engineers use the Merchant Health API (`GET /api/admin/merchants/[id]/health`) to triage issues proactively before the merchant calls:

```json
{
  "merchantId": "m_01...",
  "healthStatus": "healthy",
  "score": 100,
  "lastActivityAt": "2026-10-05T12:45:00Z",
  "activation": {
    "isActivated": true,
    "milestonesAchieved": 6,
    "totalMilestones": 6
  },
  "sync": {
    "pendingSyncOps": 0,
    "lastSyncAt": "2026-10-05T12:45:00Z",
    "staleSyncDevice": false
  },
  "support": {
    "openCasesCount": 0,
    "urgentCasesCount": 0
  },
  "reversals": {
    "reversalCount": 0,
    "reversalRatio": 0
  }
}
```

### Health Status Definitions
- `healthy`: Active, fully synced, 0 pending sync ops > 24h, zero open urgent cases.
- `attention_needed`: Incomplete onboarding, pending sync ops older than 24 hours, or open P2 cases.
- `at_risk`: High reversal ratio (>10%), repeated sync failures, or unresolved P0/P1 cases.

---

## 5. Escalation Path

1. **Tier 1 (Field Agent / Customer Support)**: Answers questions, assists with PIN reset, verifies network connection, checks counter QR stand.
2. **Tier 2 (Support Engineer / Admin Ops)**: Investigates sync queue logs, audits ledger transactions, checks SMS gateway delivery reports, inspects diagnostic metadata.
3. **Tier 3 (Engineering / Incident Commander)**: Investigates backend API exceptions, database lock contention, third-party payment gateway outages, or issues hotfixes.
