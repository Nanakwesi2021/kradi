# Roadmap

What is done is in [CHANGELOG.md](../CHANGELOG.md); how it works is in [architecture.md](architecture.md). This page lists what comes next, in order, based on the repository as it stands after Phase 6.

## Done

| Phase | Scope |
|---|---|
| 1 | UX/UI design and research |
| 2 | Architecture, auth, authorization, database, components, localisation |
| 3 | Ledger integrity: append-only, idempotent, audited, no negative balance |
| 4 | Merchant operations, customers, transactions, QR, receipts, notifications |
| 5 | Payment architecture (sandbox only), notification service, receipts, English/French/Arabic |
| 6 | Offline-first sync engine, conflicts, device identity, service worker, observability |
| 7 | Platform administration console, 7 RBAC roles, step-up auth, two-person corrections, reporting & exports, health monitoring |
| 8 | Production hardening, deep security audit, financial trigger immutability, automated E2E suites, performance verification, disaster recovery runbook |
| 10 | **Partial (audited in Phase 12):** `subscription_plans` and `merchant_subscriptions` tables only. No billing flow, invoice, plan enforcement or entitlement code exists in `src/`, and there are no Phase 10 tests or report. Treat as NOT IMPLEMENTED. |
| 11 | Growth engine, merchant acquisition, CRM, referrals, retention & business intelligence |
| 12 | Intelligence, automation, anomaly detection, operational AI (deterministic first; merchant assistant flag-controlled; no model provider configured) |
| 13 | Organizations (= merchants), regions, role × scope, multi-shop + switcher, invitations/transfer/offboarding, scoped offline sync, organization reporting and billing limits |

## Current: Phase 13 complete (see docs/PHASE_13_SCALE_READINESS_REPORT.md)

Next after Phase 13: payment collection for subscriptions (Phase 10 remainder), `scripts/migrate.ts`, controlled customer import + opening balances (ADR needed), API keys / webhooks when a customer needs them, daily per-shop aggregates above ~100 shops per organization.

## Phase 12 (see docs/PHASE_12_INTELLIGENCE_READINESS_REPORT.md)

Phase 11 summary:
1. **Merchant Lifecycle & CRM Engine**: 10-state lifecycle evaluation (`LEAD` -> `REACTIVATED`), internal diagnostic health score (0-100), rule-based churn detection, dynamic segmentation, and audited customer success task tracking.
2. **Anti-Fraud Referral Engine**: QR/code attribution, multi-signal fraud defense (self-referral prevention, duplicate attribution prevention, referral loop detection), qualification strictly bound to 6-milestone merchant activation, and auditable promotional rewards.
3. **Privacy-Safe Campaigns & Consent**: Strict separation of mandatory service notifications from marketing communications, explicit consent tracking, opt-out mechanisms, and non-financial UTM attribution.
4. **Targeted Announcements & Safe Experimentation**: Multi-language in-app announcements, cohort/plan/lifecycle audience targeting, deterministic DJB2 variant allocation with strict non-financial safety invariant enforcement.
5. **Business Intelligence & Regional Moroccan Analytics**: Aggregated growth funnels, 12 Moroccan economic regions reporting, revenue & retention metrics, and automated analytics data quality verification.
6. **Strict Invariant Maintained**: Growth features and CRM actions can never modify financial ledgers, customer balances, or credit limits.

## Next (after Phase 12)

1. **Phase 10 for real**: billing provider, invoices, plan enforcement and entitlements, with tests. Billing intelligence and the MRR forecast become meaningful only then.
2. **Pilot evidence for intelligence**: collect reviewed anomaly outcomes (rule precision), real assistant questions (labelled set per language), churn outcomes. See docs/AI_EVALUATION.md.
3. **Model provider decision**: evaluate a classifier on the labelled set before enabling `ai_model_provider` for one cohort.
4. **Localised alert explanations**: anomaly "what / why / next step" are stored in English; store a key + values and translate at display.
5. **Native-speaker review** of the new French and Arabic (Darija) strings (open question Q-04).

## Earlier ideas (not scheduled)

1. **Regional Merchant Ambassador Program**: Multi-region operational field teams and community ambassadors across Casablanca-Settat, Rabat-Salé-Kénitra, and Fès-Meknès.
2. **Deep Merchant Success Automation**: Automated proactive health alerts for support staff when merchant transaction frequency drops significantly.
3. **Advanced Bi-Directional WhatsApp Reminders**: Direct customer settlement confirmations and merchant interaction over official WhatsApp Business API channels.
