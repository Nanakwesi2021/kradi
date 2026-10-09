# KREDI MOROCCO — PHASE 27: ROLE-BASED OPERATIONAL DASHBOARDS

**Target Market:** Morocco  
**Execution Platform:** Antigravity  
**Document Identifier:** `PHASE_27_OPERATIONAL_DASHBOARDS.md`  

---

## 1. Executive Summary & RBAC Boundary

Operational dashboards provide real-time situational awareness across engineering, financial operations, security, and business leadership. In accordance with KREDI's data privacy and tenant isolation principles:
1. **Strict Role-Based Access Control (RBAC):** Dashboards require authenticated operator sessions with specific permissions (`health.view`, `finance.view`, `security.view`, `ops.view`).
2. **Zero Unrestricted Financial Exposure:** Dashboards display aggregated counts, volumes, latencies, and anonymized references (`TRX-...`, `RCX-...`). Cleartext customer credit balances, personal bank details, and identity documents are strictly excluded.
3. **Data Residency Compliance:** All metrics queries are executed within the trusted application boundary without sending customer records to third-party dashboard SaaS providers.

---

## 2. The Four Role-Based Operational Dashboards

### 2.1 Engineering Dashboard (`/admin/health` & `/admin/reliability`)
- **Target Audience:** SREs, DevOps, Backend & Frontend Engineers.
- **Required Permission:** `health.view`
- **Key Metrics & Widgets:**
  - **Platform Health Status:** 10 service tiles (`api`, `database`, `payments`, `notifications`, `sync`, `queues`, `webhooks`, `jobs`, `integrity`, `providers`).
  - **API Request Rates & Error Rates:** Total requests in last 5m, 5xx error percentage, rolling average.
  - **Per-Route Latency SLI:** Bounded cardinality routes with p50, p95, p99 latencies (`routeStats`).
  - **Database Diagnostics:** Connection pool utilization, active connections, query ping latency (`SELECT 1`).
  - **Queue Backlogs:** Unpublished domain events count, stale export jobs count, overdue webhook deliveries.
  - **Background Jobs Status:** Latest run status, duration, timeout status, and schedule freshness (`jobHealth`).
  - **Deployment Metadata:** Current Git commit SHA, environment (`production`), Node.js version, uptime.

### 2.2 Financial Operations Dashboard (`/admin/finance` & `/admin/payments`)
- **Target Audience:** Finance Operations, Accountants, Settlement Officers.
- **Required Permission:** `finance.view`
- **Key Metrics & Widgets:**
  - **Daily Payment Volumes:** Succeeded, pending, failed, refunded payment counts and volumes in Moroccan Dirham (MAD).
  - **Reconciliation Status:** Daily settlement batch matching rate (`settlement_batches`), clearing status.
  - **Open Reconciliation Exceptions:** Active `RCX-...` count grouped by severity (`critical`, `high`, `medium`) and type (`amount_mismatch`, `missing_at_provider`).
  - **Pending Waiver Queue:** Exceptions awaiting four-eyes secondary approval ($> 500\text{ MAD}$).
  - **Financial Integrity Summary:** Output of automated integrity checks (`runIntegrityChecks`), open findings count.
  - **Refund Tracking:** Provider refunds pending ledger reversal synchronization.

### 2.3 Security Dashboard (`/admin/security` & `/admin/audit`)
- **Target Audience:** Head of Security, Compliance Officers, Data Protection Officer.
- **Required Permission:** `security.view`
- **Key Metrics & Widgets:**
  - **Authentication Anomaly Counter:** Failed OTP login attempts (1-hour window), phone lockouts (`OTP_LOCKED`).
  - **Administrative Denials:** Admin permission access rejections (`admin.denied`), failed step-up challenges (`admin.step_up_failed`).
  - **Webhook Security Events:** Invalid HMAC signature drops, replayed webhook attempts ($> 300\text{ s}$ skew).
  - **Privileged Actions Audit Trail:** Live stream of admin changes (permission grants, setting modifications, manual reversals) with IP and user ID.
  - **Rate Limit Trigger Heatmap:** High-volume IP blocks on `/api/auth/*` and public API endpoints.
  - **Suspicious Export Activity:** Bulk data export requests exceeding volume thresholds.

### 2.4 Business Operations Dashboard (`/admin` & `/admin/commerce`)
- **Target Audience:** Country Manager, Merchant Success, Operations Team.
- **Required Permission:** `ops.view`
- **Key Metrics & Widgets:**
  - **Active Merchant Density:** Total onboarded shops, active shops trading within the last 24 hours.
  - **POS Checkout Velocity:** Gross credit and cash sales recorded across Moroccan regions (Casablanca, Rabat, Marrakech, Tangier).
  - **Offline POS Sync Health:** Mobile devices reporting pending offline queues, sync conflicts rate.
  - **SMS OTP Delivery Health:** Infobip domestic SMS delivery success rate percentage.
  - **Marketplace Liquidity:** Active catalog listings, quote requests, completed purchase orders.
  - **Customer Growth:** New customers created, digital receipt QR resolutions.

---

## 3. RBAC & Navigation Implementation Details

Verified in `src/app/admin/layout.tsx` and `src/server/admin/rbac.ts`:
- Admin routes enforce strict middleware authentication (`authorizeAdmin()`).
- Navigation tabs dynamically render only the modules authorized for the operator's specific role (`super_admin`, `financial_admin`, `operations_admin`, `security_admin`, `support_lead`).
- Accessing an unauthorized route directly returns `HTTP 403 Forbidden` and writes a security audit event (`admin.denied`).
