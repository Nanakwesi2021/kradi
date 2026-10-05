# Changelog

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
