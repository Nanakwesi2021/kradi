# KREDI Morocco — Merchant Lifecycle Model (Phase 11)

## 1. Lifecycle Philosophy

Merchant lifecycle transitions are **deterministic, explainable, and server-evaluated**.
Clients (web browser, mobile PWA, POS tablets) can never directly assign or mutate lifecycle states. All transitions are calculated by `evaluateMerchantLifecycle` in `src/server/growth/lifecycle.ts`.

---

## 2. The 10 Merchant Lifecycle States

```
                ┌──────────────┐
                │     LEAD     │ (Acquisition capture, landing page interest)
                └──────┬───────┘
                       │ Referral invite / Signup intent
                       ▼
                ┌──────────────┐
                │   INVITED    │ (Received SMS / WhatsApp / link referral)
                └──────┬───────┘
                       │ Registered phone & OTP verified
                       ▼
                ┌──────────────┐
                │  REGISTERED  │ (User account created, shop pending)
                └──────┬───────┘
                       │ Created shop configuration
                       ▼
                ┌──────────────┐
                │  ONBOARDING  │ (1–5 of the 6 activation milestones completed)
                └──────┬───────┘
                       │ Satisfied all 6 activation milestones
                       ▼
                ┌──────────────┐
                │  ACTIVATED   │ (Achieved full activation within last 14 days)
                └──────┬───────┘
                       │ Consistent multi-week credit activity
                       ▼
                ┌──────────────┐
                │    ACTIVE    │ (Regular transaction activity; healthy sync)
                └──────┬───────┘
                       │ Inactivity > 14 days or transaction drop > 50%
                       ▼
                ┌──────────────┐
                │   AT_RISK    │ (Churn risk score elevated; trigger success task)
                └──────┬───────┘
                       │ Inactivity > 30 days
                       ▼
                ┌──────────────┐
                │   DORMANT    │ (Zero activity for 30–60 days)
                └──────┬───────┘
                       │ Inactivity > 60 days
                       ▼
                ┌──────────────┐
                │   CHURNED    │ (Closed shop or abandoned ledger)
                └──────┬───────┘
                       │ Merchant logs in & records credit/repayment
                       ▼
                ┌──────────────┐
                │ REACTIVATED  │ (Returned merchant; measured for retention)
                └──────────────┘
```

---

## 3. Activation Definition & The 6 Invariant Milestones (§4)

KREDI adheres strictly to the activation criteria validated in Phase 9 and operationalized in Phase 11:

1. **Account Created (`hasAccount`)**: Valid phone verification with session token.
2. **Shop Configured (`hasShop`)**: Shop entity created with name and default credit rules.
3. **Customer Created (`hasCustomer`)**: At least one neighbourhood customer registered.
4. **Credit Posted (`hasCredit`)**: At least one legitimate debit transaction posted to the financial ledger.
5. **Payment Posted (`hasRepayment`)**: At least one settlement/repayment recorded from a customer.
6. **Successful Sync (`hasSuccessfulSync`)**: Offline operations or client state reconciled with backend database without errors.

A merchant who has only completed steps 1–5 remains in `ONBOARDING`. Only upon completing all 6 milestones does the merchant enter `ACTIVATED`.

---

## 4. Lifecycle Invariant Matrix

| Lifecycle Status | Ledger Post Allowed? | Referral Reward Eligible? | CRM Intervention Level |
| :--- | :---: | :---: | :--- |
| `LEAD` | No | No | Acquisition automated SMS/WhatsApp |
| `INVITED` | No | No | Onboarding welcome notification |
| `REGISTERED` | No | No | Shop creation prompt |
| `ONBOARDING` | Yes | No | Contextual guidance (add customer, post credit) |
| `ACTIVATED` | Yes | Yes (Qualifies referrer) | Welcome to community, share statements guide |
| `ACTIVE` | Yes | Yes (Can refer peers) | Regular product updates, feature adoption |
| `AT_RISK` | Yes | No | Customer Success follow-up task generated |
| `DORMANT` | Yes | No | Controlled reactivation campaign notification |
| `CHURNED` | Yes (account exists) | No | Optional exit feedback survey |
| `REACTIVATED` | Yes | Yes | Reactivation milestone tracked |
