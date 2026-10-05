# KREDI MOROCCO — PILOT PLAN (PHASE 9)

## 1. Executive Summary & Objective

The KREDI Controlled Pilot is designed to validate the end-to-end credit ledger, repayment recording, customer notification, and offline synchronization capabilities of KREDI Morocco with real neighbourhood merchants (hanouts) and their trusted credit customers in Casablanca and Rabat.

The primary objective is to prove that KREDI simplifies merchant credit bookkeeping, eliminates balance disputes, guarantees double-entry financial integrity, and maintains reliable operations under Moroccan telecom network conditions (including 3G/intermittent connectivity) without altering merchant operational habits.

---

## 2. Pilot Cohorts & Structure

Pilot participants are strictly managed via the `pilot_cohorts` and `pilot_cohort_memberships` database tables and the Admin Cohort Management API (`/api/admin/cohorts`).

### Cohort Definitions

| Cohort Code | Name | Target Geography | Merchant Type | Target Size | Support Owner | Feature Profile |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `PILOT-CAS-01` | Casablanca Pilot Cohort A | Casablanca (Maârif, Sidi Bernoussi) | Grocery / Alimentation Générale | 10 Merchants, ~250 Customers | Lead Onboarding Agent | Core Ledger, SMS Receipts, Counter QR |
| `PILOT-RAB-01` | Rabat Pilot Cohort B | Rabat (Agdal, Yacoub El Mansour) | Butchery / Boucherie & Dairy | 10 Merchants, ~200 Customers | Support Ops Engineer | Core Ledger, SMS, Digital Reversals |
| `PILOT-EXP-01` | Casablanca Pilot Cohort C | Casablanca (Derb Sultan) | High-Volume Corner Stores | 5 Merchants, ~150 Customers | Product Manager | WhatsApp Notification Flags, Advanced Reporting |

### Cohort Lifecycle States

Cohorts advance strictly through 6 governed lifecycle states:
1. `INVITED`: Merchants identified, vetted, and issued secure pilot invitation codes.
2. `ONBOARDING`: Merchants completing shop profile, counter QR printout, and initial carnet balance importation.
3. `ACTIVE`: Live operations; credit posting, customer invitations, repayments, and daily reconciliations.
4. `PAUSED`: Temporarily frozen if an anomaly or operational review is underway (financial ledger remains immutable).
5. `COMPLETED`: Full evaluation period reached with verified pilot success criteria.
6. `EXITED`: Formal pilot conclusion, transitioning either to Production General Availability or archival.

---

## 3. Environment & Tenant Isolation

To ensure absolute safety and prevent data contamination:
- **Pilot Environment (`APP_ENV=pilot` / `staging`)**: Runs on isolated PostgreSQL database instance (`DATABASE_URL`), isolated Redis cache, and sandbox SMS/WhatsApp gateway credentials.
- **Tenant Isolation**: All operations are strictly scoped by `merchant_id` and verified via session claims (`assertMerchantContext`). Admin cohort management acts across cohorts without bypassing tenant boundaries.
- **Zero Cross-Contamination**: Test and pilot data are physically separated from production database clusters. No synthetic transactions may ever be introduced into live production financial ledgers.

---

## 4. Rollout Strategy & Stages

Rollout progresses across 5 distinct stages. Advancement requires meeting objective entry/exit criteria:

```
[ Stage 1: Internal Team ] (5 internal test merchants, simulated ledger)
             │  Criteria: Zero type errors, 100% test pass, clean migration
             ▼
[ Stage 2: Micro Pilot Cohort ] (3 trusted merchants in Maârif)
             │  Criteria: 100% ledger reconciliation, 0 sync drops, 0 balance disputes
             ▼
[ Stage 3: Expanded Pilot Cohort ] (25 merchants across Casablanca & Rabat)
             │  Criteria: 99.5% API success, 98% SMS delivery, <2h support SLA
             ▼
[ Stage 4: Controlled Production Rollout ] (100 merchants across Greater Casablanca)
             │  Criteria: Pass full LAUNCH_CHECKLIST.md, 0 P0/P1 issues, restore drill OK
             ▼
[ Stage 5: General Availability (GA) ] (Public merchant self-registration across Morocco)
```

---

## 5. Pilot Success Metrics

| Dimension | Metric | Pilot Target Threshold | Measurement Frequency |
| :--- | :--- | :--- | :--- |
| **Financial Integrity** | Ledger Invariant Mismatches | **0 (Zero)** | Continuous (Automated Hourly Audit) |
| **Financial Integrity** | Duplicate Financial Transactions | **0 (Zero)** | Continuous (Idempotency Enforced) |
| **System Reliability** | Transaction Posting Success Rate | **≥ 99.9%** | Real-time APM |
| **System Reliability** | Offline Queue Sync Success Rate | **≥ 99.5%** | Daily Telemetry |
| **Merchant Engagement**| Merchant Activation (6 milestones) | **≥ 85%** of onboarded | Weekly Cohort Review |
| **Merchant Retention** | Weekly Active Merchants (WAM) | **≥ 80%** 4-week retention | Weekly Cohort Review |
| **Customer Adoption** | Customer Balance Verification | **≥ 60%** of active accounts | Daily Funnel Metric |
| **Support SLA** | Time to First Response | **< 30 minutes** | Continuous Support Ops |
| **Support SLA** | Critical Issue Resolution | **< 2 hours** | Continuous Incident Ops |
| **User Satisfaction** | Overall Pilot CSAT (Merchant & Customer) | **≥ 4.5 / 5.0** | Post-pilot survey / In-app feedback |

---

## 6. Pilot Governance & Roles

- **Pilot Lead / Platform Owner**: Overall sign-off on cohort progression, go/no-go decisions, and stage advancement.
- **Support Operations Owner**: Dedicated contact for pilot merchants, monitoring in-app feedback (`/api/m/feedback`) and support cases (`/api/admin/support`).
- **Financial Controller / Auditor**: Daily review of automated data quality audits (`/api/admin/analytics/data-quality`) and ledger reconciliation reports.
- **On-Call Reliability Engineer**: Responsible for alert monitoring, incident response (SEV-1 to SEV-4), and rollback execution if abort criteria are met.
