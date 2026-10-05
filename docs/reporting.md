# Operational & Financial Reporting Definitions

This document defines the metrics, calculation methods, constraints, and audit rules implemented in KREDI's reporting engine (`src/server/reporting/index.ts`) for Phase 7 (§37–45).

All financial figures are computed directly from the append-only ledger (`ledger_transactions`) or the trigger-maintained authoritative customer balance (`customer_accounts.balance_minor`). Product analytics and client-reported metrics are never used for financial or operational figures.

---

## 1. Metrics Registry

The metric identifiers correspond directly to `METRICS` in `src/server/reporting/index.ts`:

| Metric Identifier | Name | Unit | Definition & Calculation Method |
|---|---|---|---|
| `transactions_count` | Transaction Count | Integer count | Number of ledger rows (`credit`, `payment`, `reversal`) created within the reporting window. A reversal is an immutable row and is counted as its own transaction. |
| `credit_posted` | Credit Posted (Gross) | Minor units (centimes, MAD) | Sum of `amount_minor` of all `credit` rows created in the period. Gross volume: a credit reversed later is included here, while its reversal is accounted under `reversals`. |
| `payments_recorded` | Payments Recorded | Minor units (centimes, MAD) | Sum of `amount_minor` of all `payment` rows created in the period, spanning both cash and integrated online payments. |
| `reversals` | Reversals Volume | Minor units (centimes, MAD) | Sum of `amount_minor` of all `reversal` rows created in the period. |
| `net_change` | Net Outstanding Change | Minor units (centimes, MAD) | Sum of `effect_minor` across all ledger rows created in the period. Represents the exact net change of outstanding debt over the period: `credit_posted - payments_recorded - reversals`. |
| `outstanding_credit` | Outstanding Credit | Minor units (centimes, MAD) | Sum of current customer balances in scope (`customer_accounts.balance_minor`). As of a historical date: sum of `effect_minor` of every row created before the end of that day. |
| `active_customers` | Active Customers | Integer count | Distinct customer accounts with at least one posted ledger row within the trailing 30 days. |
| `online_payment_success_rate` | Payment Success Rate | Percentage (0–100%) | `succeeded / (succeeded + failed + cancelled + expired)` among digital payments initiated in the period. Open/pending payments are excluded. |
| `notification_delivery_rate` | Notification Delivery Rate | Percentage (0–100%) | `(sent + delivered) / (sent + delivered + failed)` among messages created in the period. Skipped messages (opted out, no provider) are excluded. |
| `sync_conflict_rate` | Sync Conflict Rate | Percentage (0–100%) | `rejected / received` among offline operations first received by the server in the period. |

---

## 2. Standard Reports

The reporting engine exposes eight standard report types (`REPORTS`):

1. **`transaction_volume`**: Aggregates daily transaction counts, gross credit posted, payments recorded, reversals, and net change.
2. **`outstanding_credit`**: Tracks total outstanding debt in the platform over time and by merchant/shop.
3. **`merchant_activity`**: Active shops, transaction counts per shop, volume, and active customer reach.
4. **`customer_growth`**: New customer accounts created, cumulative customer count, and activity distribution.
5. **`merchant_growth`**: Merchant onboarding counts by lifecycle status (`pending`, `active`, `restricted`, `suspended`).
6. **`payment_success`**: Online payment attempts, success rate, failures by cause, and provider distribution.
7. **`notification_delivery`**: Customer notification volume by channel (SMS, WhatsApp), delivery rates, and failure breakdowns.
8. **`sync_reliability`**: Offline operation ingestion volume, conflict/rejection rates by reason code, and device sync latency.

---

## 3. Scope, Calendar, and Timezone Rules

- **Platform vs. Shop Timezone**:
  - When querying a specific shop: uses the shop's configured timezone (default: `Africa/Casablanca`).
  - When querying platform-wide: uses the platform reporting timezone setting (`platform_settings.reporting_timezone`, default `Africa/Casablanca`).
- **Calendar Days**: Days are bounded as `[00:00:00, 24:00:00)` in the applicable timezone.
- **Maximum Query Range**: Queries are limited to 366 days (`MAX_RANGE_DAYS`).
- **Database Grouping**: Timezone aggregation uses positional `GROUP BY 1` in SQL queries to prevent dialect incompatibilities with parametrized timezone expressions.

---

## 4. Export & Audit Rules

1. **Background Job Execution**: Reports requested for export (`POST /api/admin/exports`) are processed asynchronously via `export_jobs`.
2. **Format**: UTF-8 encoded CSV with BOM prefix (`\uFEFF`) to ensure clean rendering in Microsoft Excel across Arabic, French, and English characters.
3. **Immutability & Retention**: Export artifacts expire after 24 hours.
4. **Security & RBAC**:
   - Access to financial reports requires `report.view`.
   - Access to exports requires `report.export`.
   - All report views and export downloads generate immutable records in `audit_logs`.
