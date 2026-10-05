# KREDI MOROCCO — DATA QUALITY & LEDGER INTEGRITY AUDITING (PHASE 9)

## 1. Automated Data Quality Architecture (§27)

To guarantee that no silent financial corruption, orphaned entities, or reconciliation anomalies persist in KREDI Morocco, the system provides an automated, read-only Data Quality Audit engine (`src/server/reporting/data-quality.ts` accessible via `GET /api/admin/analytics/data-quality`).

### Non-Mutating Invariant
**DATA QUALITY CHECKS ARE STRICTLY OBSERVATIONAL AND READ-ONLY.**
Under no circumstances do audit routines automatically mutate, repair, or delete records. Any identified anomaly produces an alert and forensic record for investigation under the Financial Incident Rule (§21).

---

## 2. Core Integrity Checks & Invariants

| Check ID | Integrity Rule | Target Table(s) | Detection Logic | Acceptable Threshold |
| :--- | :--- | :--- | :--- | :--- |
| `LEDGER-01` | Non-Negative Account Balance | `customer_accounts` | `balance_minor < 0` | **0 (Zero)** |
| `LEDGER-02` | Ledger Sum Matches Account Balance | `customer_accounts`, `ledger_transactions` | `account.balance_minor != SUM(credits - payments)` | **0 (Zero)** |
| `LEDGER-03` | Currency Invariant | `shops`, `customer_accounts`, `ledger_transactions` | `currency != 'MAD'` | **0 (Zero)** |
| `SYNC-01` | Duplicate Pending Sync Operations | `sync_operations` | Duplicate `operation_id` or `idempotency_key` in queue | **0 (Zero)** |
| `PAYMENT-01`| Unresolved Stale Pending Payments | `payment_attempts` | `status = 'pending' AND created_at < NOW() - 2 hours` | **0 (Zero)** |
| `REL-01` | Orphaned Customer Accounts | `customer_accounts`, `customers` | `customer_accounts.customer_id` not found in `customers` | **0 (Zero)** |

---

## 3. Automated Audit Execution & Reporting

Authorized administrators with `report.view` permission can run the audit at any time:

```bash
curl -X GET https://pilot.kredi.ma/api/admin/analytics/data-quality \
  -H "Authorization: Bearer <ADMIN_SESSION_TOKEN>"
```

### Example Audit Response:
```json
{
  "totalChecksRun": 6,
  "passedChecks": 6,
  "failedChecks": 0,
  "isHealthy": true,
  "anomalies": [],
  "auditedAt": "2026-10-05T13:30:00Z"
}
```

If an anomaly is detected, `isHealthy` evaluates to `false` and detailed forensic entries are emitted to the alerting pipeline and admin dashboard.
