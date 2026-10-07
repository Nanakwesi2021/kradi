# Changelog

## 0.20.0 — Phase 20: commerce OS (products, stock, POS sales, returns, cash, suppliers, orders, CRM, automation)

Report: [docs/PHASE_20_COMMERCE_OS_READINESS_REPORT.md](docs/PHASE_20_COMMERCE_OS_READINESS_REPORT.md). Everything is behind `commerce_os` / `commerce_enterprise` (off) **and** the owner's own activation; a shop that activates nothing sees the app as before.

### Added
- Catalog: products (organization scope, SKU/barcode unique per organization, weighed units), insert-only versioned prices with one resolver (shop promo > shop > organization promo > organization), promotions, capped manual discounts.
- Inventory: immutable typed movements as the source of truth; `stock_levels` maintained by trigger and protected against direct writes; counts with value-based review; transfers between locations; reconciliation that reports, never corrects.
- Sales/POS: checkout through `postCredit` / `recordCashSale` in one transaction (cash, credit, mixed); server quote; drafts; returns through `reverseTransaction` (internal reason `sale_return`) with debt-first refund; receipts from authoritative records; POS screen with scanning and an offline fallback.
- Offline: sync protocol 3 adds the `sale` operation (protocols 1–2 still accepted).
- Cash drawer sessions with expected/counted/variance and manager review.
- Suppliers, purchase orders with four-eyes approval above a threshold, idempotent receiving with discrepancies.
- Orders with stock reservation; fulfilment creates the sale through checkout.
- Merchant CRM: tags, notes (blacklist wording refused, audited, soft delete), behaviour segments, customer 360 by role.
- Automation engine (closed catalogue; tasks only; dedupe, loop/depth guards, rate limits), low-stock alerts, reorder estimates (never orders).
- Bounded, read-only, timeout-guarded reports; CSV imports (products, suppliers, opening stock) with preview, approval and resumable processing.
- Admin `/admin/commerce` (`commerce.view`, counts only). Migration 0019 (additive).

### Changed
- Customer and merchant data exports (format /2) include commerce and CRM records.
- Receipt page labels the `provider_refund` and `sale_return` correction reasons.

## 0.19.0 — Phase 19: KREDI network (consented connections, opt-in directory, read-only partners)

Report: [docs/PHASE_19_NETWORK_READINESS_REPORT.md](docs/PHASE_19_NETWORK_READINESS_REPORT.md). All network features are flag-off.

### Added
- Consent-based customer connections (QR / link; scan grants nothing), per-shop consent with revocation that stops that shop's messages.
- Opt-in public shop profiles and a rate-limited directory (no "list all").
- Partner lifecycle (application, review, sandbox, production), read-only scopes, 1 h installation-bound tokens, ids-only webhooks.
- Customer and merchant self-exports; network access log; anomaly rules for invitation spam, connect probing, referral farming and partner scope denials.
- Migration 0018 (additive).

## 0.18.0 — Phase 18: financial intelligence, predictive operations and decision support

Report: [docs/PHASE_18_INTELLIGENCE_READINESS_REPORT.md](docs/PHASE_18_INTELLIGENCE_READINESS_REPORT.md). Decision: **GO** for the intelligence layer (decision support, no financial authority); **NO-GO** for promoting predictive models to merchants or enabling the model provider until real pilot outcomes exist.

### Added
- Model registry: lifecycle, model cards, deployment (active + shadow), audited rollback (`intelligence.manage`, step-up).
- Versioned feature layer with a data-quality gate.
- Merchant health engine (admin-only, operational).
- Repayment pattern and payment-delay estimators, in shadow, with recorded outcomes.
- Evaluation (backtest, stored outcomes), PSI drift and fairness reports; feedback.
- Reconciliation work queue: priority, explanations, groups, candidate matches (read-only).
- Admin screens for health, models and model health, and the Finance work queue.
- Migration 0017 (additive).

### Changed
- Assistant: customer names are removed before any provider call; prompt version recorded per call; "how much money do I have" is clarified instead of refused; parser `intent-rules/2` (negation, French accents, phrasing) after a golden-set run found three defects.
- `payment-delay/2` retired after shadow evaluation found a right-censoring bias; `payment-delay/3` uses a Kaplan–Meier prior.

## 0.17.0 — Phase 17: financial infrastructure, reconciliation, settlement and treasury controls

Report: [docs/PHASE_17_FINANCIAL_READINESS_REPORT.md](docs/PHASE_17_FINANCIAL_READINESS_REPORT.md). Decision: **GO** for record integrity; **NO-GO** for real-money settlement and platform billing (no provider, no legal review). Nothing regulated is activated.

### Fixed in existing money flows (audit F1–F5)
- Failed refunds are kept (they were deleted); refund state machine; one live refund per payment; refunds cannot be deleted.
- Pending / timed-out / interrupted refunds are driven to completion with the same provider key; the reversal is keyed by the refund.
- Verified payments whose ledger posting was interrupted are recovered and posted exactly once.
- Admin corrections are `executing` until the reversal exists, and recovered after a crash.

### New (flag `finance_infrastructure`, off; sandbox provider only)
- Central idempotency records; versioned, immutable fee schedules with half-up integer fees.
- Double-entry clearing journal: DB-enforced balance, immutability, period locks; trial balance; reversal entries; period close with evidence.
- Provider statement import and deterministic reconciliation (13 exception types, deduplicated, never deleted, append-only history, four-eyes waivers).
- Settlement batches and items from provider reports (`net = gross − fees + adjustments` enforced), fee checks against the schedule in force, manual adjustments with four-eyes, delayed-settlement detection.
- Money trace, payment search, reports by domain; `/admin/finance` screen (fr/ar/en) with adjustment requests and period close.
- Finance permissions (`finance.view/reconcile/approve/configure`), step-up for approve/configure.
- Seven integrity checks, five risk signals, three financial events, a `finance` job (every 15 min).
- Migration 0016 (refund statuses renamed in place; requires a refund pause during deploy).

## 0.16.0 — Phase 16: reliability, observability, performance and scale readiness (includes the Phase 14 repair)

Report: [docs/PHASE_16_SCALE_READINESS_REPORT.md](docs/PHASE_16_SCALE_READINESS_REPORT.md). Decision: **NO-GO** for production scale until the operational P1s are closed (no environment, monitoring, on-call, scheduler, SMS provider, managed backups).

### Phase 14 repaired
- Migration 0014 rewritten (additive; the draft re-created Phase 9–13 objects and would have been silently skipped on existing databases).
- API keys: one shop per key, scopes, manager role at most, `/api/v1` only, creator must remain an owner, per-key and per-shop rate limits.
- Webhooks: per-endpoint sealed secret and timestamped HMAC signature, SSRF guard, delivery outside transactions with leases, backoff + jitter, dead letter, retry/replay, per-endpoint fairness, allow-listed payload.
- Developers screens translated (fr/ar/en) and moved to audited API routes.

### Reliability
- Request/trace ids (W3C `traceparent`) in every log line, event, webhook and job; `errorCode` no longer redacted.
- `/api/health/live`, `/api/health/ready`; deep health adds webhooks, jobs, integrity, circuits; `/api/admin/reliability`.
- DB-backed fixed-window rate limits (all instances share them).
- Circuit breakers + timeouts on SMS, payments, AI and webhooks.
- Job runner (`job_runs`, no overlap, crash recovery) and `/api/internal/jobs/{job}`.
- Poison domain events isolated per savepoint and dead-lettered after 5 attempts.
- Set-based data-integrity monitor (`integrity_findings`, `INT-…` references, never repairs).
- DB pool bounds: pool size, connection timeout, statement and idle-in-transaction timeouts.
- `scripts/migrate.ts` (reviewed runner), `scripts/dr-drill.sh`, `scripts/http-journeys.mjs`, `scripts/check-bundle.mjs`, `.github/workflows/ci.yml`.

### Performance
- Each browser receives only its own language's dictionary: −68 KB gzip JS per page.
- New indexes: audit-log reference/operation lookups, event dispatch queue (26.6 → 0.32 ms).
- Measured on PostgreSQL 16 with 2M ledger rows: see docs/perf/phase16-*.json.

## 0.13.0 — Phase 13: organizations, regions, multi-shop and scale readiness

Report: [docs/PHASE_13_SCALE_READINESS_REPORT.md](docs/PHASE_13_SCALE_READINESS_REPORT.md).

### Merchant
- Multi-shop: with a plan that allows it, owners add shops (optionally copying credit rules) and switch shop from the home header or More. Single-shop merchants see no change.
- `/org` organization console (mobile first): today / 7 / 30-day totals from the shops' ledgers, regions, shops, staff and organization roles, invitations (link valid 7 days, for the invited phone only), transfer, removal, plan and billing status (owner and finance), recent activity, CSV report export.
- `/join/:token` invitation acceptance; organization-only roles (regional manager, finance) land on `/org`.

### Platform
- Migration `0013_phase13_organizations.sql` (additive): `regions`, `organization_members` (backfilled `org_owner` per merchant), `invitations`, `shops.region_id`, `sessions.active_shop_id`, `sync_devices.status`, plan `max_shops` / `max_regions`, organization country MA / currency MAD (CHECKs).
- `src/server/org/*`: role × scope authorization, entitlements, shops/regions/switcher, members, reports.
- Sync binds every request to its queue's shop and refuses revoked devices; the client keeps such operations queued.
- Removing staff (shop owner flow) now revokes that shop's devices and clears it as their active shop; organization offboarding also revokes sessions.
- Admin: `billing.manage` (finance admin, owner; step-up): plans (`PUT /api/admin/plans/:id`) and organization subscriptions (admin merchant page).
- Anomaly rule `cross_scope_attempts`.
- Organization report: one anti-join instead of four correlated subqueries (1 000 shops: 1.30 s → 0.82 s).

### Fixes
- Phase 6 lock test depended on machine speed (two `Date.now()` calls around a 10 ms lease) → fixed clock.

## 0.12.0 — Phase 12: intelligence, automation, risk detection & operational AI

Deterministic first: every figure is a query on the ledger or operational tables; a model may only classify questions (flag, budget, schema validation) and no provider is configured. Report: [docs/PHASE_12_INTELLIGENCE_READINESS_REPORT.md](docs/PHASE_12_INTELLIGENCE_READINESS_REPORT.md).

### Merchant
- Home: "Needs your attention" panel (at most `insights_max_visible`, prioritised: urgent → financial → operational → recommendation) and an optional TODAY summary; below the Credit / Payment buttons; "Insights unavailable while offline" when offline.
- Customer page: factual block (payment overdue, last payment, 90-day history, whether a reminder can be sent now and why not). No score, no label.
- Assistant (`/m/assistant`, flag `merchant_assistant`, off by default): collections today / 7 / 30 days, who owes, recent payments, what happened today, how-to; EN/FR/AR/Darija; answers link to the records; "Record a 100 MAD payment from Ahmed" produces a proposal the merchant confirms, executed by the existing payment endpoint.
- Reminders (`/m/more/reminders`, owner): cooldown, 30-day maximum, quiet hours, minimum days after a payment, automatic reminders opt-in (flag `automated_reminders`, off by default).
- **Behaviour change:** the manual "Reminder" button now obeys the reminder policy (cooldown, maximum, quiet hours, opt-out) and explains a refusal.

### Admin
- `/admin/intelligence`: security, financial, operations, growth, support and AI sections; alerts with what / why / evidence / next step; review (confirm, dismiss, false positive, escalate, resolve) with reason and audit; run detection now; reconciliation queue in investigation order; error clusters and incident candidates (create incident through the existing workflow); stuck offline devices and refusals by app version; payment providers 24 h vs 7 days; churn (LOW/MEDIUM/HIGH with reasons); subscriptions; MRR ACTUAL vs FORECAST with method, periods, uncertainty, assumptions (INSUFFICIENT_DATA under 3 months); AI usage, cost, budget, provider status; rule feedback (precision only with ≥ 10 reviews).
- Support case page: case assistant (redacted summary, suggested category/priority, related records, duplicates, related incidents, next step).
- Permissions `intelligence.view`, `intelligence.review`, `ai.view`; settings `insights_max_visible`, `ai_daily_requests_per_shop`, `ai_daily_budget_micros`, `ai_model`, `ai_allowed_tools`, `ai_usage_retention_days`, `ai_logging_level`.

### Platform
- `src/server/intelligence/*`: insights, reminders policy + automation, 12 anomaly rules (`anomaly-rules/1`), churn rules (`churn-rules/1`), operational intelligence, AI provider abstraction, guard, intent parser, tools, assistant, usage.
- `POST /api/internal/intelligence` scheduler (anomalies, automated reminders, AI usage retention).
- Audit actions: `intelligence.anomaly_reviewed`, `intelligence.detection_run`, `intelligence.reminder_policy_updated`, `intelligence.reminder_blocked`, `intelligence.automated_reminder_queued`, `ai.action_proposed`.

### Fixes found during the Phase 12 audit
- Phase 8, 9 and 11 tests created and migrated their database inside the test body and timed out under load (12 intermittent failures); setup moved to hooks.
- Roadmap claimed Phase 10 (billing, plan enforcement) was done; only two tables exist. Corrected.
- `package.json` / `APP_VERSION` still said 0.7.0 after Phases 8–11; now 0.12.0.

## 0.11.0 — Phase 11: growth engine, merchant acquisition, CRM, referrals, retention & business intelligence

### Merchant Lifecycle & CRM Foundation
- **10-State Merchant Lifecycle Model**: Deterministic evaluation (`LEAD` -> `INVITED` -> `REGISTERED` -> `ONBOARDING` -> `ACTIVATED` -> `ACTIVE` -> `AT_RISK` -> `DORMANT` -> `CHURNED` -> `REACTIVATED`) based strictly on verifiable milestone evidence.
- **Diagnostic Merchant Health Score**: Implemented internal operational health algorithm (0-100) scoring activity recency, 30-day transaction volume, customer reach, repayment recording ratio, and sync health. Internal diagnostic tool for customer success only; explicitly decoupled from customer creditworthiness.
- **Rule-Based Churn Risk Engine**: Configurable churn indicators detecting inactivity thresholds (7/14/30 days), zero transaction volume, incomplete onboarding, and stale sync queues.
- **Audited Customer Success Operations**: Admin CRM routes (`/api/admin/growth/crm/[id]`) for adding internal notes, assigning account owners, and managing customer success tasks (`OPEN`, `IN_PROGRESS`, `WAITING`, `COMPLETED`, `CANCELLED`).
- **Dynamic Merchant Segmentation**: Queryable, reproducible cohort segmentation (`new_merchants`, `activated`, `highly_active`, `low_activity`, `dormant`, `at_risk`, `churned`, `referred`).

### Referral Engine & Multi-Signal Anti-Fraud Defense
- **Referral Generation**: Dedicated merchant referral interface (`/m/more/referral`) generating human-readable codes (`KREDI-XXXXXX`), WhatsApp deep links, SMS templates, and secure QR tokens.
- **Anti-Fraud Guardrails**: Complete defense suite against self-referral, duplicate referral attribution, and circular referral loops between colluding merchants.
- **Strict Activation Qualification**: Referral qualification is strictly gated by the 6-milestone merchant activation check (`checkMerchantActivation`); rewards cannot be triggered by mere account creation or link clicks.
- **Auditable Rewards Distribution**: Support for subscription credits and fee waivers with complete audit trail entries (`audit_logs`) and zero ability to modify financial ledgers.

### Campaigns, Attribution & Consent Separation
- **Privacy-Safe Campaign Attribution**: UTM parameter tracking (`utm_source`, `utm_medium`, `utm_campaign`, `utm_content`) without capturing or logging sensitive financial details or customer PII.
- **Marketing Consent Separation**: Formal segregation of mandatory transactional service notifications (credit alerts, receipts, OTPs) from promotional marketing campaigns. Full opt-in and opt-out support via `marketing_consents`.

### Targeted Announcements & Safe Experimentation
- **In-App Announcements System**: Targeted announcements (`/api/admin/growth/announcements` and `/api/m/announcements`) filtered by audience criteria (cohort, subscription plan, lifecycle state, language), with read/dismiss tracking.
- **Deterministic Experimentation Engine**: Safe variant allocation using DJB2 hashing on user ID with strict non-financial invariant enforcement (experiments cannot alter financial calculations, ledger operations, or security policies).

### Business Intelligence & Analytics Quality
- **Growth & Regional Analytics**: Built comprehensive BI service (`src/server/growth/bi.ts`) computing DAM, WAM, MAM, retention/churn rates, and geographic distribution across all 12 Moroccan economic regions.
- **Automated Analytics Quality Check**: Integrated verification detecting duplicate events, missing attribution, invalid referral states, and unlinked rewards without altering financial records.

### Automated Test Coverage
- `tests/phase11/growth-lifecycle-crm.test.ts`: Lifecycle transitions, health scoring, churn detection, and CRM notes/tasks.
- `tests/phase11/referrals-fraud-rewards.test.ts`: Referral attribution, self-referral rejection, loop rejection, 6-milestone qualification, and reward audit trail.
- `tests/phase11/campaigns-announcements-experiments.test.ts`: UTM attribution, marketing consent separation, announcement targeting, and experimentation safety invariants.
- **Total Phase 11 Test Results**: 13/13 passing tests.

## 0.9.0 — Phase 9: controlled pilot, product analytics, support operations & launch readiness

### Pilot Cohort Management & Feature Flagging
- **Pilot Cohort Architecture**: Added `pilot_cohorts` and `pilot_cohort_memberships` supporting 6 governed cohort lifecycle states (`INVITED`, `ONBOARDING`, `ACTIVE`, `PAUSED`, `COMPLETED`, `EXITED`), support owner assignment, and notes.
- **Advanced Flag Targeting**: Extended feature flag evaluation with environment scoping, cohort targeting, shop ID targeting, role targeting, and deterministic percentage rollouts based on DJB2 hashing.
- **Admin Cohort API**: Built `/api/admin/cohorts`, `/api/admin/cohorts/[id]`, and `/api/admin/cohorts/[id]/members` with strict RBAC enforcement (`cohort.manage`) and admin audit logging.

### Product Analytics & Activation Funnel
- **Privacy-Conscious Telemetry**: Implemented privacy-first analytics pipeline (`src/server/domain/analytics.ts`) with strict property whitelisting. Unconditionally drops passwords, OTPs, auth tokens, transaction amounts, and raw balances.
- **6-Milestone Merchant Activation Funnel**: Built automated activation tracker evaluating: (1) Account Created, (2) Shop Configured, (3) First Customer Created, (4) First Credit Posted, (5) First Payment Posted, and (6) First Successful Sync.
- **Authoritative Financial Analytics**: Built `/api/admin/analytics/funnel` pulling core metrics (total credit, repayments, outstanding balance, reversal count) exclusively from `ledger_transactions` and `customer_accounts`.

### Support Operations & Data Quality
- **In-App Pilot Feedback & Diagnostic Intake**: Implemented `/api/m/feedback` allowing merchants to submit feedback and report issues with automatic, zero-leakage diagnostic metadata capture (app version, OS, device, network, last sync time).
- **Merchant Health Monitoring**: Built `/api/admin/merchants/[id]/health` calculating operational health status (`healthy`, `attention_needed`, `at_risk`) from activation milestones, pending sync queues, support tickets, and reversal ratios.
- **Automated Data Quality Audit Engine**: Implemented `/api/admin/analytics/data-quality` executing 6 non-mutating checks: non-negative balances, ledger-to-balance reconciliation, currency invariants, duplicate sync queue operations, stale pending payments, and orphaned accounts.

### Automated Testing & Verification
- **Phase 9 Test Suites**:
  - `tests/phase9/pilot-cohorts-flags.test.ts`: 3 tests covering cohort CRUD, membership isolation, and cohort-targeted flag rollouts.
  - `tests/phase9/pilot-funnel-analytics.test.ts`: 3 tests covering the 6-milestone merchant activation journey, conversion funnel, and authoritative financial metrics.
  - `tests/phase9/pilot-support-data-quality.test.ts`: 3 tests covering in-app feedback with diagnostic capture, merchant health evaluation, and automated data quality audits.
- **Test Suite Total**: 34 passing test files, 293 automated tests (100% pass rate).

### Documentation
- Created `docs/PILOT_PLAN.md`: Scope, cohort structure (`PILOT-CAS-01`, `PILOT-RAB-01`), 5-stage rollout progression, and success criteria.
- Created `docs/PILOT_RUNBOOK.md`: Field onboarding checklist, carnet paper migration, counter QR deployment, and offline troubleshooting.
- Created `docs/PRODUCT_ANALYTICS.md`: Event taxonomy, property whitelisting, privacy invariants, and funnel definitions.
- Created `docs/SUPPORT_RUNBOOK.md`: In-app feedback intake, diagnostic metadata rules, support SLAs, and merchant health monitoring.
- Created `docs/INCIDENT_RESPONSE.md`: SEV-1 to SEV-4 definitions, on-call protocol, and §21 Cardinal Financial Incident Rule.
- Created `docs/LAUNCH_CHECKLIST.md`: Formal 7-category launch checklist with PASS/FAIL criteria.
- Created `docs/ROLLBACK_PLAN.md`: Explicit rollback criteria (§32) and executable operational rollback procedures.
- Created `docs/DATA_QUALITY.md`: Automated check specifications and read-only non-mutating invariant.
- Created `docs/PHASE_9_PILOT_READINESS_REPORT.md`: Comprehensive Phase 9 deliverable report with scorecards, findings, risks, and GO decision.

## 0.8.0 — Phase 8: production hardening, security, QA & end-to-end validation

### Security & Hardening
- **Database Immutability Triggers**: Added PostgreSQL trigger `prevent_ledger_mutation` that aborts any `UPDATE`, `DELETE`, or `TRUNCATE` operations on `ledger_transactions` with `KREDI_IMMUTABLE`. Added `prevent_audit_mutation` for `audit_logs`.
- **Operational Log Sanitization**: Added recursive key regex masking in `src/server/log.ts` preventing credentials, OTPs, auth tokens, session secrets, and payment credentials from appearing in server logs.
- **Production Security Headers**: Added HSTS (`max-age=63072000; includeSubDomains; preload`), CSP, and strict origin validation for mutative HTTP endpoints in `next.config.ts`.
- **Dual-Mode Health Probes**: Enhanced `/api/health` with a sub-millisecond liveness probe and an active database readiness probe (`/api/health?ready=1`) that exposes zero system metadata.
- **Tenant Isolation & IDOR Proof**: Audited and proved that all customer, payment, credit, and shop resources strictly enforce tenant bounds and return 404/403 upon cross-merchant tampering.

### Automated Test Suites
- **Security & Tenancy Hardening Suite (`tests/phase8/security-tenancy-hardening.test.ts`)**: 8 automated tests covering OTP lifecycle, session revocation, IDOR, staff privilege boundaries, admin RBAC boundaries, XSS/injection, and CSRF origin verification.
- **Financial Invariants Suite (`tests/phase8/financial-invariants.test.ts`)**: 5 automated tests verifying DB trigger immutability, reversal single-use rules, balance non-negativity, idempotency replays, and platform-wide ledger-to-balance reconciliation (0 mismatches).
- **End-to-End Critical Paths Suite (`tests/phase8/e2e-critical-paths.test.ts`)**: 5 automated tests covering the Golden-Path E2E Journey (§61), Security & RBAC Journey (§63), Digital Payment & Webhook Journey (§64), Admin Operations Journey (§65), and Trilingual Key Parity across English, French, and Moroccan Arabic with RTL support (§73, §74, §84).
- **Total Test Suite**: 31 test files, 284 passing automated tests (100% pass rate).

### Documentation
- Created `docs/PRODUCTION_READINESS.md`: 18-category scorecard (4.8/5.0), production launch checklist, blocker evaluation, and GO decision.
- Created `docs/SECURITY_AUDIT.md`: P0-P3 classifications, threat modeling, attack scenario analyses, and verification evidence.
- Created `docs/PERFORMANCE_AUDIT.md`: DB indexes, slow query analysis, mobile 3G considerations, latency baselines, and stress limits.
- Created `docs/E2E_TEST_REPORT.md`: Comprehensive walkthrough of golden-path, failure/sync, security, payment, and admin journeys.
- Created `docs/DISASTER_RECOVERY.md`: RPO/RTO metrics, PostgreSQL WAL PITR backup strategy, and outage recovery playbooks.

## 0.7.0 — Phase 7: platform administration and governance

### Major features

- **Platform Administration Console (`/admin`)**: 23 server-rendered administrative pages and workflows built with zero client-side JavaScript for maximum security and performance.
- **Granular RBAC (7 Roles)**: Replaces legacy `users.is_platform_admin` with 7 dedicated roles in `platform_admins`: `platform_owner`, `platform_admin`, `financial_admin`, `compliance_admin`, `support_lead`, `support_agent`, and `analytics_admin`. Admin sessions are capped at 12 hours.
- **Step-up Verification**: High-risk actions (merchant restrictions/suspensions, role changes, flag toggles, system settings) enforce step-up re-authentication within 10 minutes via phone OTP.
- **Two-Person Rule for Corrections**: Administrative corrections to the ledger require dual authorization: an initiator submits an approval request, and an independent second admin reviews and approves or rejects it. Enforced at the database level (`CHECK (requester_user_id != approver_user_id)`). Approved corrections post through the ledger as `admin_correction`.
- **Merchant Lifecycle Management**: Explicit lifecycle states (`pending`, `active`, `restricted`, `suspended`, `deactivated`, `rejected`). "Restricted" merchants can still collect debt and accept repayments, but cannot issue new credit.
- **Customer Support Suite**: Search and detail views with least-privilege PII masking (phones masked unless holding `customer.view_pii`), audited access, and ticket tracking.
- **Unified Global Search**: Multi-domain search across merchants, customers, transactions, payments, and support cases, strictly partitioned by role permissions.
- **Authoritative Reporting Engine**: Direct calculation of 10 core metrics and 8 standard reports derived exclusively from `ledger_transactions` and trigger-maintained balances. Product analytics are never used for financial reporting.
- **Asynchronous Background Exports**: Long-running report exports run as background jobs (`export_jobs`), producing UTF-8 BOM CSV files compatible with spreadsheet applications, expiring after 24 hours.
- **Platform Health & Incident Management**: Subsystem health indicators (API latency, database, payments, notifications, sync) and incident logging with public status exposure (`/api/status`).
- **Device Catch-Up**: `/api/sync/status` enables offline devices to query the server status of refused or failed operations, supporting operator retries.
- **Complete Trilingual Localization**: Over 550 new administrative translation keys in English, French, and Moroccan Arabic (Darija), with complete RTL layout support.

### Database changes

- Migration `0009_phase7_admin.sql`:
  - New tables: `platform_admins`, `admin_approvals`, `support_cases`, `support_case_events`, `incidents`, `incident_events`, `feature_flag_states`, `platform_settings`, `export_jobs`.
  - Merchant status lifecycle enum: `merchant_status`.
  - Session tracking: `reauthenticated_at` and `ip` fields.
  - Sync operations: `payload` and `admin_retries` columns.
  - Transaction sources: added `admin_correction`.
  - Audit logging indexes for administrative traceability.

### Security

- Complete non-repudiation: all administrative actions, data views, and state changes generate immutable rows in `audit_logs`.
- Impersonation explicitly omitted to prevent audit pollution and unauthorized data access.
- Role-based PII redaction on customer phone numbers and merchant private notes.
- Step-up verification prevents unauthorized use of unattended admin consoles.

### Tests

- 34 automated Phase 7 tests:
  - `tests/phase7/rbac.test.ts` (8): full role-by-permission access matrix.
  - `tests/phase7/admin-flows.test.ts` (11): merchant lifecycle, step-up auth, two-person corrections, support ticketing.
  - `tests/phase7/admin-ops.test.ts` (9): operator sync retries, health monitors, settings, flags, incidents.
  - `tests/phase7/reporting.test.ts` (6): mathematical alignment between reports and authoritative ledger transactions.
- Admin scale test `tests/perf/admin-scale.test.ts` for 1k / 10k / 100k merchants and up to 1M transactions behind `PERF=1`.

## 0.6.0 — Phase 6: offline-first sync and reliability

### Major features

- One sync engine (`src/client/offline/engine.ts`) for every queued operation. It works in priority and creation order, resolves dependencies, sends batches of 25, and reads results per operation. It uses bounded retries with jittered backoff, recovers from crashes, and lets only one runner work per user across tabs (Web Locks, with an IndexedDB lease fallback).
- Network state engine: online / offline / reconnecting / degraded (slow). It is driven by real request outcomes and API probes, not just the browser flag. There is one app-wide indicator (banner and header icon) in EN/FR/AR, placed for RTL.
- Offline customer creation with a local id (`local:<operationId>`). Credits and payments for that customer wait for it and then target the server id. A retried creation never duplicates the customer.
- Sync Center: transactions, customers and items needing attention, each with one plain sentence and its actions. Actions are view or use the existing customer, create anyway, send again, owner override, claim (v1 record), and remove.
- Pending screens say "Saved offline" / "Payment pending sync". They show the confirmed balance, the pending amount and the estimate after sync, plus the OP reference, and state that this is not a receipt yet.
- The customer profile shows confirmed, pending and estimated balance while operations wait.
- The customer picker shows customers saved on this phone. Offline, it searches a "last known" cached list.
- Sign-out warns about unsent operations and keeps them owner-scoped; this user's read cache is cleared.
- Product analytics are queued offline in a separate, bounded store.
- Offline policy: new money operations may be recorded offline for 72 h after the server last confirmed the session.
- Service worker (`public/sw.js`): hashed assets plus a self-contained `/offline` page that lists this user's queued operations from IndexedDB, in three languages.

### Database changes

- Migration `0008_phase6_sync.sql`:
  - `sync_devices`: device per user and shop, versions, reported queue, last sync.
  - `sync_operations`: every received offline operation, payload fingerprint, status, receive and mismatch counts.
  - `customer_accounts.client_operation_id`, unique per shop.
- IndexedDB `kredi` v2 (stores `operations`, `device`, `cache`, `analytics`). Migrates v1 `pending_operations` atomically.

### API changes

- `POST /api/sync` protocol 2: `protocol`, `deviceId`, `appVersion`, `localSchemaVersion`, `queue {size, oldestCreatedAt}`. New kinds `createCustomer` and `reversal`, plus `accountRef` for an offline-created customer. Results gain `ref` and status `error`. Protocol 1 is still accepted.
- New error code `VERSION_MISMATCH` (426).
- `GET /api/admin/sync`, `GET /api/admin/sync/devices` (platform admin).
- `GET /api/admin/metrics` gains a `sync` section and seven sync alerts.
- `GET /offline`: data-free fallback document.

### Security

- Device data is owner-scoped. Logout wipes read snapshots and never deletes money.
- v1 records without an owner are shown only after the server confirms the customer is in the signed-in shop.
- The service worker never caches API responses, page HTML or RSC payloads.
- No tokens, OTPs, passwords or payment data on the device (tested).
- At sync the server re-authorizes session, membership, role, limits and tenant. The owner override is never replayed.

### Fixed

- On-screen amounts used a fixed "," decimal mark in English (Phase 5 regression). Limit chips stripped ",00" but not ".00".
- The offline queue could be sent under another signed-in user on a shared phone (records had no owner).
- "Failed" offline operations were retried forever; now they are bounded.

### Tests

- `tests/phase6`: sync and chaos (25), local database and migration (10), network, display and service worker (8), money rendering (1), performance (6). Mutation-checked: removing crash recovery or customer idempotency fails the suite.

### Known limitations

- Cold start without network shows the offline page (queue, statuses), not the full app. Navigating to a page not yet loaded needs the network.
- Reversal is supported by the protocol and tests but has no offline UI.
- Real PostgreSQL concurrency, real devices (Android Chrome, iOS Safari) and a production service-worker run are not verified: production needs `DATABASE_URL`, and the browser QA ran against the dev server.
- Background Sync API not used (unsupported on iOS); sync runs when the app is open or becomes visible.
- Last successful sync time is kept in memory only (reset on reload).

## 0.5.0 — Phase 5: payments, notifications, three languages

- English, French and Arabic as first-class languages: typed dictionaries (English baseline), locale registry, resolution user → cookie → browser → English, controlled fallback with missing-key tracking, full RTL.
- Payment provider adapter and state machine (initiated, pending, processing, succeeded, failed, cancelled, expired, refunded). Signed, deduplicated webhooks with amount/currency checks and provider confirmation. Ledger posting exactly once; refunds separate from corrections; reconciliation that reports and never repairs. Sandbox provider for development and tests only. No real provider is configured (NOT CONFIGURED).
- Notification service: channel adapters (SMS configured through the dev outbox; WhatsApp, email and push NOT CONFIGURED), versioned templates in three languages, attempts, bounded retries, recipient's language.
- Receipts in three languages; secure, expiring, revocable share links.
- Admin operations page: metrics, alerts, payment/webhook/notification lookups.
- Migrations `0006_phase5_enums.sql`, `0007_phase5_payments_i18n.sql`.

## 0.4.0 — Phase 4: merchant operations and customer experience

### Added

- Event-driven customer notifications: domain events → dispatcher (one message per event) → delivery worker with retries and backoff → provider receipt webhook. Statuses queued / sent / delivered (receipt only) / failed / skipped (opted out or no provider). Cron endpoint `POST /api/internal/notifications`.
- SMS content with date/time, amount, new balance, shop and reference; "settled" and "limit reached" variants; customer's chosen language; no bidi control characters in SMS.
- Customer preferences: SMS opt-out and language (`/api/me/preferences`, customer profile).
- Customer management: similar-name warning (FR/AR folding), optional note, restrict/reactivate new credit (`PATCH /api/accounts/:id`), `GET /api/customers/similar`.
- Statuses "Soldé" and "Limite atteinte".
- Merchant history: filters by type (incl. corrections), state, customer and date range; every row opens a transaction detail (author, method, source, message status, correction links).
- Receipts from the ledger: share via WhatsApp/SMS links, native share sheet when available, `.txt` download (`GET /api/transactions/:id/receipt`).
- Single-use, rate-limited customer QR with a "Nouveau QR" button.
- Network indicator: offline (after 3 s), reconnecting (health probe), syncing.
- Credit confirmation re-reads the balance from the server and says when it is using the last known balance.
- Explicit payment method on the payment screen (cash only is enabled).
- Merchant home: pending actions (disputes, failed messages).
- Product analytics with allow-listed names and properties; flow timings for credit, payment and customer creation.
- Localised page titles (FR/AR); Enter continues on amount screens; larger touch targets.
- Scale tests (100/1k/10k customers, 1k/10k/100k transactions) and 49 Phase 4 tests.

### Changed

- The ledger no longer writes notification rows; it emits events only.
- Payments are accepted on restricted (suspended) accounts.
- Customer list ordered by balance then id descending (index order).

### Fixed

- Shop history cursor skipped rows sharing a millisecond.
- Daily nets in Activité counted corrected lines.
- Receipt claimed "SMS prévu" from the shop setting instead of the real message state.
- Arabic "up to date" label read as "paid off" for customers who still owe.
- A correction's intermediate negative balance was shown to customers.
- Filter panel overflowed on small phones; amounts were cut in receipt rows.

## 0.3.0 — Phase 3: ledger integrity

### Added

- Per-account seq chain verified by the database, composite tenant foreign keys, non-negative balances, TRUNCATE blocks.
- Mandatory idempotency key with replay/mismatch handling and audit; rejection audit.
- Over-limit override requires permission, shop setting and a reason (audited).
- Domain events outbox; reconciliation runs (admin) that never repair; admin lookups.
- API envelope and translated error format; strict money schemas (MAD only).
- Offline queue states (queued, syncing, synced, failed, conflict) and conflict resolution.
- Financial engine, random-invariant and financial security test suites (85 tests).

## 0.2.0 — Phase 2 foundation

### Added

- Phase 2 application foundation: Next.js 16 + TypeScript strict + Drizzle/PostgreSQL (PGlite for development and tests).
- Phone + OTP authentication with hashed codes, attempt limits, per-phone rate limits, server-side sessions (HttpOnly, SameSite=Lax cookies), logout/revocation, session-expired screen.
- Tenant model (merchant → shop → staff with owner/manager/staff roles) and a permission matrix enforced in domain services; audit of denied attempts.
- Customers (one person per phone, one account per shop, duplicate detection across phone formats), credit limits with audit.
- Ledger: credit, cash payment, correction (reversal + optional replacement), cash sales; integer centimes; idempotent on client operation ids; append-only enforced by database triggers; cached balance checked against the ledger at commit.
- Offline foundation: IndexedDB operation queue, connectivity banner, sync centre, automatic retry with backoff, `/api/sync` batch replay, rejected operations kept for review.
- Customer QR (opaque 5-minute token, shop-scoped resolution) and merchant scanner (BarcodeDetector).
- Customer portal: balance, history, transaction detail, dispute, QR, pay screen (in-shop only until a payment provider exists).
- Notification outbox (queued, not delivered: provider is Phase 4); dev SMS outbox for OTP.
- French and Arabic (RTL) with typed translation keys; single MAD formatter; Moroccan dates.
- Design system components from the approved Phase 1 "Carnet" system.
- 53 automated tests.
