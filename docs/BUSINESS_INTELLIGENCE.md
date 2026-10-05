# KREDI Morocco — Business Intelligence & Data Warehouse Architecture (Phase 11)

## 1. Business Intelligence Domains (§32)

KREDI delivers five core business dashboards to executive and operations teams:

### Growth Dashboard
- **Acquisition Funnel**: Visitors → Signups → Activated Merchants → Retained Merchants.
- **Organic & Referral Growth**: Peer referral generation, accepted invites, conversion rates.
- **Activity Volume**: Daily (DAM), Weekly (WAM), and Monthly Active Merchants (MAM).

### Commercial & Revenue Dashboard
- **Monthly Recurring Revenue (MRR)**: Invoiced and collected commercial plan subscriptions (in MAD).
- **Annual Recurring Revenue (ARR)**: $\text{MRR} \times 12$.
- **Plan Distribution**: Free / Starter / Pro / Multi-shop breakdown.
- **Paid Churn**: Canceled or lapsed subscriptions.

### Product & Feature Adoption Dashboard
- **Core Feature Utilization**: Offline mode syncs, QR code payments, statement sharing, WhatsApp receipts.
- **Device & Client Distribution**: Android PWA vs iOS Safari vs Desktop POS.

### Operations & Diagnostics Dashboard
- **Sync Reliability**: Real-time ratio of applied vs rejected sync operations.
- **Notification Delivery**: SMS / WhatsApp delivery latencies and provider error codes.
- **Support Tickets**: Open cases, resolution times, recurring issues.

### Authoritative Financial Summary (§13, §32)
- **Gross Credit Extended**: Total volume of customer debit transactions.
- **Gross Repayments Collected**: Total cash and digital debt settlements.
- **Net Outstanding Credit**: Total uncollected customer debt across all active shops.
- **Strict Invariant**: All financial analytics are computed directly from `ledger_transactions` (never inferred from analytics events).

---

## 2. Reporting Architecture & Workload Isolation (§33)

To ensure zero impact on merchant point-of-sale response times:
1. **Operational ACID Store**: PostgreSQL with read-committed transactions, dedicated to fast ledger posts, customer balance lookups, and authentication.
2. **Analytics Isolation**: Heavy analytical aggregations (cohort heatmaps, monthly MRR curves) run on read replicas or scheduled materialized view tables (`merchant_crm_profiles`, aggregate materialized views).
3. **Data Quality Audits (§35)**: Daily automated checks verify zero negative ledger balances without credit overrides, zero orphaned referrals, and timestamp consistency.
