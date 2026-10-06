# Financial regulatory boundaries (Phase 17 §3, §26–§27, §69)

**This document is an engineering boundary, not legal advice.**
- Every statement about what is or is not regulated in Morocco is **REQUIRES_LEGAL_REVIEW**.
- Nothing here has been reviewed by counsel, Bank Al-Maghrib or any regulator.

## What KREDI is today

A **record-keeping tool**. A merchant records what a customer owes them (Domain A), and can let a customer pay through a third-party payment provider (Domain C). The provider is the regulated party that collects and pays out.

KREDI does **not**:

| Activity | State | Evidence in code |
|---|---|---|
| Hold customer or merchant funds | No | No KREDI bank, wallet, float or reserve account exists in any table (TREASURY_ARCHITECTURE.md) |
| Lend or extend credit itself | No | Credit is the merchant's. KREDI records it. No KREDI-funded balance exists |
| Issue e-money, wallets or stored value | No | No such table or flow |
| Initiate payouts to merchants | No | No payout tables or flow (SETTLEMENT_ARCHITECTURE.md §Merchant payouts) |
| Move money between parties | No | Settlement records are imported provider reports. KREDI computes nothing it then pays |
| Score customers for third parties | No | No credit score, no export of risk signals (FINANCIAL_RISK_ENGINE.md) |
| Charge merchants (billing collection) | No | Plans and subscriptions exist; invoices and collection are NOT BUILT (audit F10) |
| Compute or remit tax | No | `fee_schedules.tax_treatment = REQUIRES_LEGAL_REVIEW`; never computed |

## Lines that would require legal approval before crossing

Each line below is a product decision. None is an engineering one.

1. **Collecting funds into a KREDI account** (even briefly). This is likely payment-institution territory. It needs safeguarding, a licence or an agent arrangement, and bank-statement reconciliation.
2. **Paying merchants from KREDI**, or splitting payments. The same applies.
3. **Charging a KREDI fee on payments.** The fee engine supports it (`fee_type = platform`), but VAT treatment, disclosure and contract terms need review first.
4. **Billing merchants by card or direct debit.** This needs a billing provider, invoice numbering, and VAT rules for Moroccan invoices.
5. **Sharing customer debt data outside the merchant**, for example with lenders or bureaus. Consent and data protection (law 09-08, CNDP) apply.
6. **Credit decisions or limits set by KREDI.** Currently forbidden by design (FINANCIAL_RISK_ENGINE.md §31).
7. **Interest, late fees or penalties on customer debt.** Not supported; usury and consumer-credit rules apply.
8. **Cross-border or non-MAD amounts.** MAD only is enforced in schema checks and validators.

## How the boundary is enforced

| Control | Mechanism |
|---|---|
| Settlement / reconciliation / journal off by default | Feature flag `finance_infrastructure` (default off). Admin finance POSTs and the finance job's flagged steps refuse while it is off (VERIFIED, `security.test.ts`) |
| Sandbox only | The only payment adapter that implements `listTransactions` / `listSettlements` is the sandbox. A real adapter must be written, reviewed and configured before any real statement can arrive |
| No god mode | No API route can set a balance, a payment status or a settlement amount (VERIFIED, `security.test.ts`). The DB refuses edits and deletes of ledger rows, journal rows, settlement items, fee schedules and exception history |
| AI cannot move money | No AI tool can post, reverse, refund, settle or change fees or limits (VERIFIED) |
| Four-eyes | Waivers above the threshold and every manual adjustment need a second finance admin, never the requester (VERIFIED) |

## Activation checklist (none of these is done)

- [ ] Legal opinion on the chosen model (provider-collects / merchant-of-record), in writing. REQUIRES_LEGAL_REVIEW
- [ ] Signed provider contract, including statement and settlement report formats and fee schedule
- [ ] Real adapter implementing `getPayment`, `refund`, `getRefund`, `listTransactions`, `listSettlements`, with a contract test against the provider sandbox
- [ ] Tax treatment of any KREDI fee. REQUIRES_LEGAL_REVIEW
- [ ] Finance operations staffed (two people, for four-eyes) and trained on the runbooks
- [ ] Alert routing for finance alerts (ALERTING_POLICY.md) live
- [ ] Flag change recorded with the approval reference in its reason
