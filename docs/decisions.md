# Architecture decisions

Format: context → decision → consequences. Newest last.

## ADR-001 Next.js App Router, single deployable

**Context.** Master spec §15 recommends Next.js + TypeScript + PostgreSQL. Empty repository.
**Decision.** One Next.js 16 app. Server Components call domain services directly for reads; mutations go through `/api/*` route handlers so the offline queue can replay them with the same idempotency keys.
**Consequences.** One authorization path (domain services) for both pages and API. API remains usable by a future native client.

## ADR-002 Drizzle ORM; PGlite for development and tests

**Context.** The development sandbox cannot run a Postgres server (shared memory blocked) or bind ports.
**Decision.** Drizzle schema + SQL migrations. `DATABASE_URL` → node-postgres; otherwise embedded PGlite (real Postgres compiled to WASM) in `./.data` for dev and in memory for tests. Production refuses to start without `DATABASE_URL`.
**Consequences.** Tests run real SQL (constraints, triggers, row locks) but not against a networked Postgres; concurrency under a real connection pool must be re-verified in staging (open item).

## ADR-003 Money as integer centimes, bigint, explicit currency

Every amount is an integer number of centimes in a `bigint` column with a `currency` column constrained to `MAD`. JS numbers are accepted only when `Number.isSafeInteger`. One formatter (`src/lib/money.ts`).

## ADR-004 Append-only ledger enforced by the database

`ledger_transactions` and `audit_logs` reject UPDATE/DELETE via triggers. Corrections append a `reversal` row (unique `reverses_transaction_id`) and an optional replacement. `customer_accounts.balance_minor` is a cache written only inside the posting transaction under a row lock; a deferred constraint trigger rejects any commit where it differs from the sum of posted effects.

## ADR-005 Idempotency on client operation ids

Money endpoints require a client-generated UUID `operationId`, unique per shop. A repeat returns the original result (`replayed: true`); the same id with different content returns `IDEMPOTENCY_MISMATCH`. Concurrent duplicates are resolved by the unique index. The offline queue reuses the id, so retries never double-post.

## ADR-006 Tenant = shop, resolved server-side

Shop id is never accepted from the client; it comes from the actor's active staff membership. Cross-tenant ids return `NOT_FOUND` (same as nonexistent) to avoid an existence oracle. Customers are global persons by phone with no name; names live on the per-shop account, so shops cannot see each other's data.

## ADR-007 No CSS framework

**Context.** The approved design exists as a small token/component CSS system. Master spec suggests Tailwind.
**Decision.** Port the design system to one global stylesheet with CSS variables and logical properties (RTL for free). No Tailwind.
**Consequences.** Fewer dependencies; components use semantic class names that match the design board.

## ADR-008 Provider boundaries, no fake success

SMS and payment providers are interfaces (`src/integrations`). Without a provider, OTP works only through the development outbox (refused in production), customer notifications stay `queued`, and digital payment returns `PAYMENT_UNAVAILABLE`. Nothing reports "sent" or "paid" without a provider confirmation.

## ADR-009 Offline: in-session queue first, service worker later

Phase 2 ships the queue, sync endpoint, banners and conflict review. A service worker for cold-start offline (opening the app with no network) is deferred to Phase 3. *Superseded by ADR-022 to ADR-031 (Phase 6).*

## ADR-010 Arabic isolation

Interpolated values in Arabic strings are wrapped in Unicode isolates (FSI/PDI) by the translator, and amounts/phones are rendered in `<bdi dir="ltr">`, so Latin names and numbers never reorder Arabic text.

## ADR-011 Single-entry ledger (Phase 3)

One row per money movement on the customer's account (`effect_minor` signed, `balance_after_minor`, `account_seq`), not double-entry `ledger_lines`. KREDI records what a customer owes one shop; there is no second account to balance against yet. The per-account chain (seq + balance_after, verified by a BEFORE INSERT trigger) gives the running-balance proof that double-entry would. Revisit when payment providers or financing introduce accounts the shop does not own.

## ADR-012 Status "reversed" is derived (Phase 3)

Every stored row stays `posted`; a transaction is "reversed" when a reversal row points at it. The original row never changes, so the append-only trigger has no exception.

## ADR-013 Random references (Phase 3)

`K-`/`P-`/`C-`/`A-` + 8 characters from an unambiguous alphabet, unique in the database. Sequential numbers would leak each shop's volume to its customers and make references guessable.

## ADR-014 No negative balance (D-11, Phase 3)

Overpayment is refused (`AMOUNT_EXCEEDS_BALANCE`), not stored as prepaid credit; a reversal that would leave the account below zero is refused unless it carries a replacement. Enforced by `accounts_balance_nonneg`. Intermediate `balance_after` inside one correction can be negative and is never displayed.

## ADR-015 API envelope (Phase 3)

`{ data, requestId }`; money mutations add `reference` and `status` (posted / reversed / replayed); errors are `{ error: { code, message, fields?, details?, requestId } }` with a translated, safe message. `X-Request-Id` on every response.

## ADR-016 Notifications are produced from domain events (Phase 4)

**Context.** Phase 2 wrote the notification row inside the ledger transaction. That couples money posting to messaging, and gives no single place to apply preferences, language and templates.
**Decision.** The ledger and customer services only emit domain events (same DB transaction). A dispatcher turns committed events into messages (`notifications.event_id` unique: at most one message per event), a worker sends them, and only a signed provider receipt sets "delivered". Both run after the HTTP response (`next/server` `after`) and from a cron endpoint for retries.
**Consequences.** A failing or slow provider can never delay or roll back a money operation; the merchant sees the true state (queued, sent, delivered, failed, skipped with reason). "Credit limit reached" is a line inside the credit SMS, not a second SMS (cost).

## ADR-017 Single-use customer QR (Phase 4)

A resolved QR is consumed atomically (`consumed_at`); a second scan answers `QR_USED`. A photo of a customer's screen is useless after the first scan. Tokens still expire after 5 minutes, resolve only in the owning shop and are rate-limited per merchant user.

## ADR-018 Analytics by allow-list (Phase 4)

Event names and property names are allow-listed and values are restricted to booleans, small integers and lowercase tokens, so personal or financial data cannot be recorded by mistake. Analytics never replace the audit log.

## ADR-019 Folded names for search and duplicate warnings (Phase 4)

`customer_accounts.name_search` stores the name without case, accents, Arabic short vowels or hamza/ta-marbuta variants; the same function folds queries, and the migration backfill is tested against it. Same phone in a shop = hard stop; similar name (bigram similarity ≥ 0.85, or one name is the other's first word) = soft warning the merchant confirms. Contains-search is a sequential scan inside one shop (24 ms at 10 000 customers on PGlite); a `pg_trgm` index is the next step if shops grow beyond that.

## ADR-020 Restricted accounts still accept payments (Phase 4)

"Bloquer les nouveaux crédits" sets the account to suspended: new credit is refused (`ACCOUNT_INACTIVE`), payments are accepted, so a customer can always pay off a debt. Closed accounts accept nothing. The balance is never changed by a status change.

## ADR-021 Merchant history filters as a plain GET form (Phase 4)

Type, state and date range are query parameters evaluated in SQL with keyset pagination. The form works without JavaScript and the browser never downloads the ledger to filter it. The keyset cursor keeps `created_at` at microsecond precision (as text): a millisecond cursor skipped rows in tests.

## ADR-022 Local database: IndexedDB, owner-scoped, versioned (Phase 6)

Financial operations live only in IndexedDB (`src/client/offline/idb.ts`), never `localStorage`: it is transactional, survives reloads and restarts, and its versionchange upgrades are atomic. Records are scoped to `userId:shopId`. Read snapshots (customer names, last known balances) are in a separate store, so they can be wiped on logout without touching unsent money. No encryption at rest: a key would have to live on the same device (no protection against device compromise) and the data is limited to what the merchant already sees on screen. Device loss is mitigated by logout, by session revocation server-side, and by keeping no secrets locally.

## ADR-023 Sync protocol 2: one endpoint, per-operation results (Phase 6)

`POST /api/sync` carries ≤ 25 operations in order and returns one result per operation (`applied | replayed | rejected | error`), so one refusal never blocks the rest. Each operation is applied through the same domain service as online. The server records every received operation in `sync_operations` (not a ledger: no amounts are authoritative there). Version 1 bodies are still accepted.

## ADR-024 Idempotency key = client operation id, payload pinned once applied (Phase 6)

The device's UUID is the idempotency key for every mutation (ledger `client_operation_id`, `customer_accounts.client_operation_id`). A retry returns the original result. An applied key reused with a different payload is refused (`IDEMPOTENCY_MISMATCH`) and counted. A key whose earlier request was *refused* may come back changed, because the merchant may have decided "create anyway". A timeout is never treated as a failure.

## ADR-025 Conflicts are never resolved automatically (Phase 6)

A business refusal at sync leaves server data untouched and puts the operation in `conflict` with its code. Only the merchant resolves it: use the existing customer, create anyway, send again, owner override online, or remove. The owner over-limit override is never replayed from a queue. Dependent operations wait for their customer's resolution and are never refused because of it.

## ADR-026 Retry policy (Phase 6)

Exponential backoff with jitter (2 s base, 5 min cap). Server failures count against a budget of 5, then the operation is `failed`: kept, and sent again only on request. Requests with no answer do not consume the budget, because a shop can be offline for days. Reconnect events and "Try again now" skip the backoff, but never revive `failed`.

## ADR-027 Offline financial rules and session expiry (Phase 6)

- Credit, cash payment, cash sale and customer creation may be recorded offline.
- Digital payments, over-limit overrides and QR resolution need the server.
- New offline records are refused 72 h after the server last confirmed the session on the device.
- Everything is re-authorized at sync against the current session, membership, role, limits and balances.
- An expired session pauses sending without losing anything. A removed staff member's operations are refused and kept.

## ADR-028 Device identity (Phase 6)

A random per-install id (no hardware data, no fingerprinting) identifies the device in `sync_devices` per user and shop, with versions and the queue size the device reports. That report is the only way to see work that has not reached the server.

## ADR-029 Cache strategy (Phase 6)

Only display data is cached: customer names and last known balances, labelled as such, refreshed on every read, replaced after a posting, never shown past 7 days, wiped on logout. Balances, limits, payment status and authorization are always read from the server, and the confirmation sheet re-reads the balance.

## ADR-030 PWA: minimal service worker, self-contained offline page (Phase 6)

The worker caches only hashed build assets and one data-free `/offline` document. It never caches API responses, page HTML or RSC payloads, which carry personal data and would outlive a logout on a shared phone. The offline page is a single HTML document (no chunks), so it works whatever build is cached. Cold start offline therefore shows the queue, not the full app. A full offline app shell is deferred: it would mean caching personal pages.

## ADR-031 Version compatibility (Phase 6)

App version, sync protocol and local schema version are declared in `src/lib/sync-protocol.ts`, and the device sends them with each request. An unsupported protocol is refused before anything is applied (`VERSION_MISMATCH`, 426). The device keeps its queue and asks for an update. Nothing is converted server-side.

## ADR-032 v1 records without an owner (Phase 6)

Local schema v1 did not record who made an operation. Migrated records belong to no one. A record is shown only to a merchant whose shop the server confirms owns that customer, and is sent only after that merchant confirms it is theirs. Cash sales from v1 cannot be verified that way and stay stored but hidden. v1 only ever ran in development builds.

## ADR-033 Platform Administration RBAC with 7 Discrete Roles (Phase 7)

Platform administration replaces the legacy boolean `is_platform_admin` with 7 explicit roles in `platform_admins`: `platform_owner`, `platform_admin`, `financial_admin`, `compliance_admin`, `support_lead`, `support_agent`, and `analytics_admin`. Every admin action is gated by fine-grained permissions. There is no omnipotent superuser; support roles are restricted to masked PII, financial actions require specialized permissions, and admin sessions are strictly capped at 12 hours.

## ADR-034 Step-up Verification for High-Risk Actions (Phase 7)

Critical administrative actions (such as merchant suspension/reactivation, staff disabling, platform settings modification, and admin role assignment) require step-up verification: the admin must have re-authenticated via phone OTP within the last 10 minutes (`reauthenticated_at`). This bounds the impact of unattended workstations or session hijacking without degrading read productivity.

## ADR-035 Two-Person Rule for Platform Ledger Corrections (Phase 7)

No single administrator can unilaterally correct or alter a ledger record. Platform corrections require two distinct individuals: an initiating admin creates a correction request with reason and evidence in `admin_approvals`, and a second authorized admin reviews and approves or rejects it. A database CHECK constraint enforces `requester_user_id != approver_user_id`. When approved, the ledger engine posts an immutable reversal and replacement with `source = 'admin_correction'`.

## ADR-036 Asynchronous CSV Exports with UTF-8 BOM (Phase 7)

Platform exports are executed asynchronously via `export_jobs` rather than synchronous request streaming. Exports generate CSV files prefixed with the UTF-8 Byte Order Mark (`\uFEFF`) to ensure seamless rendering of Arabic, French, and English characters in spreadsheet software such as Microsoft Excel. Export artifacts are securely stored and automatically expire after 24 hours.

## ADR-037 Registry-Enforced Feature Flags and Platform Settings (Phase 7)

Feature flags and system settings are strictly defined in code registries (`src/server/admin/flags.ts` and `src/server/admin/settings.ts`). Dynamic or arbitrary keys cannot be inserted into the database; every flag and setting has a declared type, validator, default value, and permission requirement. Changes are fully audited with before-and-after values.

## ADR-038 Multi-Factor Authentication (MFA) Not Implemented (Phase 7)

True Multi-Factor Authentication (TOTP, FIDO2/WebAuthn, hardware security keys) is NOT implemented. The step-up verification mechanism re-verifies the primary single factor (phone OTP) and is explicitly documented as single-factor step-up, not MFA. True multi-factor authentication is deferred to future enterprise security hardening.

## ADR-039 Impersonation Intentionally Omitted (Phase 7)

Administrative impersonation ("log in as merchant" or "view as customer") is intentionally excluded from the platform (§56). Impersonation obscures non-repudiation, compromises audit integrity, and introduces significant privilege escalation risks. Administrators view merchants and customer accounts strictly through dedicated, audited support screens with masked PII and explicit permission checks.

## ADR-040 Backup and Disaster Recovery Not Configured (Phase 7)

Automated database snapshots, continuous WAL archiving, point-in-time recovery (PITR), and cross-region disaster recovery runbooks are NOT CONFIGURED in the local/development environment. The data model and trigger architecture support full replication and point-in-time audit replay, but physical infrastructure backup automation must be configured upon deployment to managed cloud PostgreSQL.

