# KREDI Morocco — Merchant Referral System & Anti-Fraud Architecture (Phase 11)

## 1. Growth Loop & Merchant Referral Flow (§2, §16, §46)

In Moroccan neighbourhood commerce, trust is relational: grocers, butchers, and kiosk owners recommend software to their peers only when it reliably serves their business. KREDI leverages this natural organic loop:

```
MERCHANT A (Active Shopkeeper)
       │
       │ Generates Referral Link / QR / WhatsApp invite
       ▼
MERCHANT B (Neighbourhood Shop)
       │
       │ Registers phone & completes OTP verification
       ▼
SHOP CONFIGURATION
       │
       │ Onboards first customer
       ▼
FIRST CREDIT POSTED
       │
       │ First repayment recorded
       ▼
FULL ACTIVATION (Stage 9 Achieved)
       │
       ▼
[System Automation: Referral Qualified]
       │
       ▼
[Auditable Reward Distribution]
(1-Month Subscription Credit or Pro feature period applied to Merchant A)
```

---

## 2. Referral States (§17)

Every referral transitions through deterministic lifecycle states:

```
CREATED ──► CLICKED ──► SIGNED_UP ──► ACTIVATED ──► QUALIFIED ──► REWARDED
   │                                                    ▲
   └──► EXPIRED                                         │
   │                                                    │
   └──► REJECTED (Fraud, Self-Referral, Loop) ──────────┘
```

- **CREATED**: Outbound invite code generated (`KREDI-XXXXXX`).
- **CLICKED / SIGNED_UP**: Merchant B registers account using code.
- **ACTIVATED**: Merchant B is actively onboarding.
- **QUALIFIED**: Merchant B satisfies all **6 core milestones**: Shop + Customer + Credit + Repayment + Sync + Account.
- **REWARDED**: Commercial subscription credit granted and recorded in audit log.
- **REJECTED**: Anti-fraud signal triggered.
- **EXPIRED**: Inactive for > 90 days without activation.

---

## 3. Anti-Fraud Defenses (§18)

Referral abuse undermines business sustainability. KREDI enforces strict defensive checks:

1. **Self-Referral Prevention**: `referrerMerchantId === referredMerchantId` throws `SELF_REFERRAL_FORBIDDEN`.
2. **Duplicate Attribution Defense**: A merchant can only ever be attributed to a referral once. Re-attributions throw `ALREADY_ATTRIBUTED`.
3. **Referral Loop Detection**: Cycle detection (A refers B, and B attempts to refer A) throws `REFERRAL_LOOP_DETECTED`.
4. **No Click/Signup Payouts**: Rewards are **strictly barred** upon simple link clicks or signups. Qualification requires real customer credit and cash repayment transactions on the ledger.
5. **Device & IP Fingerprinting**: Device hash and IP subnets are logged to prevent automated emulator script farming.

---

## 4. Reward Auditability & Ledger Isolation (§19, §20, §56)

**Critical Invariant**:
- Referral rewards are **commercial adjustments** (e.g. subscription billing credits).
- Referral rewards **CANNOT modify customer credit ledger records, customer debt balances, or shop credit limits**.
- Every granted reward logs an immutable audit event (`growth.referral_rewarded`) containing the referring merchant ID, qualifying referral ID, reward type, value, and granting actor.
