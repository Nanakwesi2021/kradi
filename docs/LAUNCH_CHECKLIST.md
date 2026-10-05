# KREDI MOROCCO — LAUNCH CHECKLIST (PHASE 9)

This formal launch checklist must be evaluated and signed off by the Platform Owner, Security Lead, and Financial Controller before advancing to Production General Availability.

---

## 1. Product & Core User Experience
- [x] Merchant registration with Moroccan mobile number (+212) and 6-digit SMS OTP verified.
- [x] Shop profile creation with MAD currency and `Africa/Casablanca` timezone locking.
- [x] Customer creation with unique phone verification and Moroccan phone normalization.
- [x] Credit recording workflow (`postCredit`) verified end-to-end.
- [x] Payment recording workflow (`postPayment`) verified with immediate balance deduction.
- [x] Digital receipt generation with tamper-evident cryptographic hash verified.
- [x] Counter QR code pairing and customer balance lookup verified.
- [x] Merchant activation funnel (6 milestones) instrumented and operational.

## 2. Financial & Ledger Integrity
- [x] Double-entry invariant verified: every credit and debit balance equates to zero net variance.
- [x] Authoritative balances calculated strictly from `ledger_transactions` (never from telemetry).
- [x] Financial amounts stored strictly as integer minor units (`MAD minor`, 1 MAD = 100 centimes). Floating point arithmetic forbidden.
- [x] Idempotency keys enforced on all financial mutations to prevent duplicate transactions.
- [x] Compensating reversal mechanism verified; direct ledger mutation strictly prohibited (§21).
- [x] Automated data quality audit engine operational (`/api/admin/analytics/data-quality`).

## 3. Security & Access Control
- [x] Multi-tenant isolation enforced at database and API levels (`tenant_id` / `merchant_id`).
- [x] Role-Based Access Control (RBAC) enforced (`owner`, `manager`, `clerk`).
- [x] Admin endpoints protected with step-up authentication and dedicated admin session claims.
- [x] High-security admin actions write immutable records to `admin_audit_logs`.
- [x] Rate limiting active across all public authentication, OTP, and transaction routes.
- [x] Zero credential leakage in logs, diagnostics, or client responses.

## 4. Offline Synchronization & Resiliency
- [x] Local IndexedDB offline queue persists mutations across page reloads and browser restarts.
- [x] Deterministic UUIDv7 operation IDs prevent duplicate postings upon reconnection.
- [x] Concurrent multi-device mutations against same shop reconcile safely without financial loss.
- [x] Stale device detection flags devices not synced within 24 hours.

## 5. Localization & Moroccan Adaptation
- [x] Full tri-lingual support: Arabic (العربية/الدارجة), French (Français), English.
- [x] Dynamic bidirectional layout: Arabic renders RTL (`dir="rtl"`), French/English render LTR (`dir="ltr"`).
- [x] Currency formatting complies with Moroccan standards (`XX,XX د.م.` / `XX,XX MAD`).
- [x] SMS and WhatsApp notification templates fully localized into Moroccan Darija and French.

## 6. Operations, Monitoring & Alerts
- [x] Admin operational health dashboard active (`/admin/dashboard`).
- [x] Merchant health monitoring API active (`/api/admin/merchants/[id]/health`).
- [x] In-app pilot feedback and diagnostic intake active (`/api/m/feedback`).
- [x] Real-time alerts configured for payment failure spikes, sync drops, and auth abuse.
- [x] SEV-1 to SEV-4 incident management runbook published (`INCIDENT_RESPONSE.md`).

## 7. Deployment, Disaster Recovery & Rollback
- [x] Automated database migration pipeline with verified schema consistency (`drizzle/0010_phase9_pilot.sql`).
- [x] Point-In-Time-Recovery (PITR) backup retention configured and verified.
- [x] Non-production disaster recovery restore drill executed successfully.
- [x] Formal rollback plan with automated migration reversibility documented (`ROLLBACK_PLAN.md`).
