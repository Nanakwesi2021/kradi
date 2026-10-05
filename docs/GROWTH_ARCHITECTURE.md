# KREDI Morocco — Growth & Retention Engine Architecture (Phase 11)

## 1. Architectural Philosophy & Invariants

The KREDI Growth Engine establishes scalable merchant acquisition, activation, retention, and referral mechanisms while strictly adhering to financial non-negotiables:

```
ACQUISITION (Campaigns, Direct, QR, Word of Mouth)
    ↓
SIGNUP & SHOP CONFIGURATION
    ↓
ONBOARDING (First Customer → First Credit → First Repayment → Offline Sync)
    ↓
ACTIVATION (All 6 core milestones achieved)
    ↓
RETENTION & EXPANSION (Repeat use, statements, digital payments)
    ↓
COMMERCIAL CONVERSION (Paid subscription plans)
    ↓
MERCHANT REFERRAL (Trusted peer invite via WhatsApp, SMS, QR)
    ↓
NEW MERCHANT ACQUISITION
```

### Critical Architectural Invariants (§56, §61, §62)
1. **Financial Ledger Isolation**: Growth features, referral rewards, marketing discounts, and CRM actions **cannot modify customer credit ledger records, balances, or transaction histories**.
2. **Non-Blocking Telemetry & Failure Isolation**: If growth analytics, CRM indexing, marketing webhooks, or referral reward services fail, **core financial transactions (credit additions, repayments, reversals) must succeed unconditionally**.
3. **No Public Credit Scoring**: Internal merchant health scores (0–100) and churn probability ratings are strictly operational diagnostic tools for customer success. They are **never exposed to customers or used to compute customer credit limits**.
4. **Tenant Isolation**: Analytics dashboards, cohort retention, and CRM queries strictly enforce tenant isolation and role-based permissions (`ADMIN_PERMISSIONS["growth.analytics"]`, `ADMIN_PERMISSIONS["growth.crm"]`). Merchants can only see their own referral and shop stats.

---

## 2. Growth Funnel Stages & Milestone Definition

KREDI tracks conversion across 13 deterministic stages:

| Stage # | Stage Name | Trigger / Completion Criteria |
| :--- | :--- | :--- |
| 1 | `visitor` | Landing page or signup screen viewed |
| 2 | `signup_started` | Phone number entered; OTP requested |
| 3 | `signup_completed` | OTP verified; user record created |
| 4 | `shop_created` | Shop record initialized with default credit rules |
| 5 | `onboarding_started` | Merchant arrives on primary action dashboard |
| 6 | `first_customer` | First customer registered in shop database |
| 7 | `first_credit` | First credit transaction posted to ledger |
| 8 | `first_repayment` | First debt settlement/repayment recorded |
| 9 | `activated` | All 6 milestones complete (Shop + Customer + Credit + Repayment + Sync + Account) |
| 10 | `retained` | Transactions recorded across 3 consecutive weeks |
| 11 | `subscribed` | Commercial subscription activated (e.g. Pro or Multishop) |
| 12 | `referred_merchant` | Outbound referral link, SMS, or QR generated and accepted |
| 13 | `successful_referral` | Referred merchant achieves full Stage 9 Activation |

---

## 3. Component Architecture & Services

The growth domain is modularized in `src/server/growth/`:

```
src/server/growth/
├── lifecycle.ts       # 10-state merchant lifecycle, operational health score, rule-based churn detection, CRM tasks
├── referrals.ts       # Referral code/QR generation, anti-fraud (loops, self, duplicate), 6-milestone qualification, auditable rewards
├── campaigns.ts       # Campaign attribution (UTM), marketing consent management (lawfully separated from service notifications)
├── announcements.ts   # In-app localized merchant announcements, audience targeting by cohort/plan/lifecycle, dismissal tracking
├── experiments.ts     # Safe UI/copy A/B testing with DJB2 deterministic hash allocation, strict non-financial safety invariant
└── bi.ts              # Business intelligence metrics (DAM, WAM, MAM, retention/churn rates, regional Morocco distribution, data quality checks)
```

---

## 4. Failure Isolation Model (§52)

```
[Merchant Client / Terminal]
         │
         │ Core Transaction Request
         ▼
┌─────────────────────────────────┐
│   POST /api/m/credit            │
│   (or POST /api/m/payments)     │
└────────┬────────────────────────┘
         │
         │ (1) Authoritative Atomic Transaction (ACID)
         ▼
┌─────────────────────────────────┐
│   drizzle.transaction()         │
│   - Inserts ledger entry        │
│   - Recalculates balance        │
│   - Records audit log           │
└────────┬────────────────────────┘
         │
         │ (2) Asynchronous Non-Blocking Event Emission
         ▼
┌─────────────────────────────────┐
│   Growth / Telemetry Listener   │
│   - Catches & logs any error    │
│   - Updates CRM activity        │
│   - Checks referral progress    │
│   * NEVER rolls back Step 1 *   │
└─────────────────────────────────┘
```
