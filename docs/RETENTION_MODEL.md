# KREDI Morocco — Merchant Retention & Cohort Analytics Model (Phase 11)

## 1. Merchant Retention Principle (§2, §11, §12)

KREDI defines retention around **real neighbourhood merchant utility**: consistently recording customer credit and repayments over time, rather than vanity login pings.

### Active Merchant Metrics
- **Daily Active Merchants (DAM)**: Unique merchants who recorded at least one credit, repayment, or cash sale in the past 24 hours.
- **Weekly Active Merchants (WAM)**: Unique merchants with ledger transactions in the past 7 days.
- **Monthly Active Merchants (MAM)**: Unique merchants with ledger transactions in the past 30 days.

---

## 2. Cohort Analysis Framework (§12)

Merchant cohorts are established by:
1. **Signup Cohort**: Month merchant registered phone and verified OTP (`users.created_at`).
2. **Activation Cohort**: Month merchant completed all 6 core milestones (`merchant_crm_profiles.activated_at`).
3. **Acquisition Source Cohort**: `referral` vs `sales_team` vs `direct` vs `social_media`.

### Retention Curves
Retention is tracked at Week 1, Week 2, Week 4, Week 8, and Week 12:

$$R_w = \frac{\text{Merchants in Cohort with Transactions in Week } w}{\text{Total Merchants in Cohort}} \times 100$$

---

## 3. Rule-Based Churn Risk Model (§10)

Before any predictive machine learning, KREDI utilizes explainable, rule-based churn indicators:

| Risk Signal | Configurable Threshold | Weight | Automated Action |
| :--- | :---: | :---: | :--- |
| Days without transaction | > 14 days | 40 pts | Contextual tip notification |
| Transaction drop vs prior 30d | > 50% drop | 30 pts | Customer Success task created |
| Repeated sync failures | ≥ 3 rejected sync ops | 20 pts | Technical diagnostics alert |
| Subscription payment failure | Failed card or renewal | 25 pts | Grace period notice (SMS/WhatsApp) |
| Onboarding stalled | > 7 days incomplete | 35 pts | Proactive call task assigned |

**Risk Level Mapping**:
- `0–49 pts`: **Low Risk** (Normal active operations)
- `50–74 pts`: **Medium Risk** (Contextual in-app guidance)
- `75–100 pts`: **High Risk / At Risk** (Dedicated Customer Success outreach)
