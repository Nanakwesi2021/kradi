# KREDI Morocco — Merchant CRM Architecture (Phase 11)

## 1. CRM Purpose & Philosophy

The KREDI Merchant CRM provides authorized internal operations and support teams with actionable visibility into merchant health, onboarding friction, and churn risks:

- **Customer Success Visibility**: Onboarding stage, 6-milestone completion, last active transaction, offline sync health.
- **Strict Role-Based Access Control**:
  - Growth Analysts & Support Agents can view merchant profiles, track milestones, and manage customer success tasks.
  - They **cannot modify financial balances, authorize transaction corrections, or issue unverified billing refunds** (§49).
- **Internal Operational Health Score (0–100)**:
  - Computed transparently based on activity recency, sync success, and support tickets (§9).
  - **NON-NEGOTIABLE INVARIANT (§9, §62)**: The Health Score is an operational diagnostic tool. It **must never be displayed to customers or used to compute customer borrowing capacity/credit scores**.

---

## 2. Merchant Segmentation (§8)

Merchants are partitioned into reproducible, deterministic operational segments:

| Segment | Filter Criteria | Operational Purpose |
| :--- | :--- | :--- |
| `new` | Registered within last 7 days | Onboarding welcome and verification |
| `activated` | Completed all 6 activation milestones | Best-practice guidance, statement generation |
| `highly_active` | ≥ 15 ledger transactions in last 7 days | Commercial tier upsell (Pro, Multi-shop) |
| `low_activity` | Activated, but < 5 transactions in last 30 days | Success outreach, feature reminders |
| `dormant` | No transactions for 21–60 days | Controlled reactivation notification |
| `at_risk` | Inactive > 7 days or sync failures > 3 | High-priority CRM task generated |
| `churned` | Inactivity > 60 days or account closed | Churn analysis, exit feedback survey |
| `multi_shop` | Merchant owns > 1 active shop | Multi-shop commercial account management |

---

## 3. Customer Success Tasks Workflow (§39, §40)

```
[System Identifies Friction]
(e.g., Merchant has not posted first repayment after 3 days)
         │
         ▼
[Automatic / Admin Task Creation]
(crmTasks table: priority p1_high, due in 72h)
         │
         ▼
[Customer Success Agent Contact]
(Guided assistance: Arabic / French / Darija phone support)
         │
         ▼
[Task Progression]
OPEN → IN_PROGRESS → COMPLETED (or CANCELLED)
         │
         ▼
[Immutable Audit Record]
writeAudit("growth.crm_task_updated")
```
