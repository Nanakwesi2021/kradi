# KREDI Morocco — Analytics & Business Intelligence Data Dictionary (Phase 11)

## 1. Core Entities & Business Definitions (§34)

| Term | Formal Definition | Authoritative Source Table |
| :--- | :--- | :--- |
| **Merchant** | A verified legal entity or sole proprietor registered to operate neighbourhood commercial shops in Morocco. | `merchants` |
| **Shop** | A physical retail establishment (hanout, butcher, bakery) with defined credit rules and ledger currency (MAD). | `shops` |
| **Customer** | A neighbourhood individual registered by a merchant for deferred payment / store credit management. | `customers`, `customer_accounts` |
| **Credit Transaction** | An immutable debit posted to a customer's ledger representing goods or services purchased on credit. | `ledger_transactions` (`type = 'credit'`) |
| **Repayment Transaction** | An immutable credit posted to a customer's ledger representing cash, bank transfer, or digital settlement. | `ledger_transactions` (`type = 'payment'`) |
| **Activated Merchant** | A merchant who has satisfied all 6 milestones: account created, shop configured, customer added, credit posted, repayment recorded, and successful sync. | `merchant_crm_profiles` (`lifecycle_status in ('activated', 'active')`) |
| **Active Merchant (DAM/WAM/MAM)** | A merchant whose shops recorded at least one ledger transaction within the specified window (24h / 7d / 30d). | `ledger_transactions` |
| **Dormant Merchant** | An activated merchant with zero ledger transactions for 21 to 60 consecutive days. | `merchant_crm_profiles` (`lifecycle_status = 'dormant'`) |
| **Churned Merchant** | A merchant with zero transactions for > 60 days or whose account has been explicitly closed. | `merchant_crm_profiles` (`lifecycle_status = 'churned'`) |
| **Referred Merchant** | A merchant who signed up with a valid referral code from an existing active merchant. | `merchant_referrals` |
| **Qualified Referral** | A referral where the referred merchant has reached full Stage 9 Activation (all 6 milestones). | `merchant_referrals` (`status = 'qualified'`) |
| **Rewarded Referral** | A qualified referral for which a commercial subscription credit has been granted and audited. | `merchant_referrals` (`status = 'rewarded'`) |
| **Monthly Recurring Revenue (MRR)** | The normalized sum of monthly commercial subscription fees across active paid merchants (in MAD). | `merchant_subscriptions` JOIN `subscription_plans` |
| **Annual Recurring Revenue (ARR)** | $\text{MRR} \times 12$. | Derived from MRR |

---

## 2. Invariant Rules on Metric Derivation (§12, §32, §56)

1. **Financial figures (Credit Volume, Repayment Volume, Net Outstanding) are NEVER calculated from marketing or analytics events**. They are derived strictly from ACID database records in `ledger_transactions`.
2. **Health scores are internal diagnostics**, not customer credit limits or public ratings.
3. **No vanity metric substitution**: A referral is never counted as successful on link click or app download alone.
