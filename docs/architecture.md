# KREDI architecture

Next.js 16 (App Router) + TypeScript strict + Drizzle ORM on PostgreSQL (PGlite for development and tests). This document describes the parts that span several modules. Each decision's reasoning is in [decisions.md](decisions.md).

## Layers

```
Browser                          Server (Next route handlers)            PostgreSQL
───────                          ────────────────────────────            ──────────
React screens (src/features)     route() wrapper: request id, CSRF,      ledger_transactions (append-only,
  └─ useMoneySubmit / forms        session → actor → shop membership,      seq chain, idempotency key)
src/client/api.ts  ── fetch ──▶    validation, error envelope            customer_accounts (cached balance,
src/client/offline/*               domain services (src/server/domain)     written only by the ledger)
  SyncProvider (React)               ledger · customers · payments ·      domain_events → notifications
  engine (pure)  ── /api/sync ─▶     notifications · sync · receipts      sync_operations · sync_devices
  idb (IndexedDB)                  integrations (SMS, payments)          audit_logs (append-only)
public/sw.js (service worker)
```

The server is the only financial authority. Balances are the sum of posted ledger rows; the device never computes one it would present as confirmed.

## Offline sync (Phase 6)

### What is allowed offline

| Action | Offline | At sync the server checks |
|---|---|---|
| Credit (purchase on credit) | queued | session, active staff membership, permission, shop active, account active and in this shop, current credit limit (no owner override from the queue), amount cap |
| Cash payment | queued | same, and that the payment does not exceed what is owed now |
| Cash sale | queued | session, membership, amount cap |
| New customer | queued (with a local id) | permission, phone format, duplicate phone in the shop, similar name, limit permission |
| Correction (reversal) | protocol supported; no offline UI yet | permission (owner), not already reversed |
| Digital (online) payment | **never** | it needs the provider and its signed webhook (Phase 5) |
| Over-limit owner override | **never queued** | the queued credit is sent without it; a refusal comes back as a conflict the owner can override online |
| QR scan | the camera works; resolving a QR needs the server (single-use, rate-limited token), so offline the merchant searches by name instead | — |

New money operations may be recorded offline only within **72 hours** of the last time the server confirmed the session on this device (`OFFLINE_GRACE_MS`). After that the app asks for the network. Whatever was recorded is still evaluated against the authorization in force when it syncs.

### Local storage

IndexedDB database `kredi`, version `LOCAL_SCHEMA_VERSION` (2). `localStorage` holds only the random device id and the service-worker development flag.

| Store | Content | Key / index |
|---|---|---|
| `operations` | pending and recently synced operations: the only financial data on the device | `operationId`; index `owner` |
| `device` | device id, operation counter, lock leases, last session confirmation per owner, current owner | `key` |
| `cache` | read snapshots for offline display: customer id, name, last known balance and limit, fetch time | `key`; index `owner` |
| `analytics` | product events waiting for the network (capped at 200) | auto; index `owner` |

Never stored on the device: session token (HttpOnly cookie only), OTP codes, passwords, payment credentials, full ledgers, and customer phone numbers in the cache (an offline-created customer's phone stays in its queued operation until it syncs).

Retention: synced operations 24 h, cancelled 7 days, cache entries shown for at most 7 days. Queued, syncing, failed and conflict operations are never purged.

### Operation model

`src/client/offline/model.ts`:

```
operationId     UUID, the idempotency key the server deduplicates on (never changes)
displayId       OP-<DEVICE>-000001, for people and support
seq             device-wide order
owner           userId:shopId: only that user in that shop sees or sends it
deviceId        random per-install id
kind            createCustomer | credit | payment | cashSale | reversal
priority        1 customer creation, 2 money operations (analytics are a separate queue)
dependsOn       operationId of the offline customer creation it needs
accountId / transactionId
body            the request body, including operationId and clientRecordedAt
display         what the merchant saw (name, last known balance): display only
state           queued | syncing | synced | failed | conflict | cancelled
attempts        server failures (retry budget, max 5)
networkAttempts requests with no answer (not counted against the budget)
nextAttemptAt, lastAttemptAt, error {code, details}, result {accountId, transactionId, reference, balanceAfterMinor}
```

Merchant-facing status words (`displayStatus`): saved on this phone only, pending sync, confirmed (posted), could not be sent (failed), to check (conflict), removed. "Reversed" is a ledger state, shown from the server's history.

### Engine

`src/client/offline/engine.ts` is plain TypeScript with injected store, transport and lock. The same code runs in the browser and in the tests against the real `/api/sync` handler.

```
run():  take the lock (busy → return)
        read this owner's operations once
        anything still "syncing" → queued   (a previous run died; same key on resend)
        repeat up to 40 times:
          batch ≤ 25 queued operations, priority then creation order,
            whose backoff elapsed (or all of them on reconnect / "try again")
            a dependent operation: parent synced → its accountId
                                   parent in this batch → accountRef = parent's operationId
                                   parent cancelled → conflict DEPENDENCY_CANCELLED
                                   otherwise wait
          mark syncing, POST /api/sync {protocol, deviceId, appVersion, localSchemaVersion, queue {size, oldest}, operations}
          outcome:
            no answer / timeout   → queued, networkAttempts+1, backoff; stop
            session expired       → queued; stop; "log in again to send N"
            version mismatch      → queued; stop; "update KREDI"
            forbidden (whole req) → conflict for the batch; stop
            malformed request     → retry one at a time to isolate it
            5xx                   → attempts+1, backoff, failed after 5; stop
            per operation: applied/replayed → synced with the server ids
                           rejected → conflict (or wait, if its customer was refused in the same request)
                           error    → attempts+1, backoff, failed after 5
```

When it runs: when the provider mounts, on the browser `online` event, when the API answers a probe after a failure, when the app becomes visible (the fallback for background sync, which iOS Safari does not support), on the earliest backoff deadline, and on "Try again now".

Backoff: exponential with jitter. The base is 2 s, doubled per attempt, capped at 5 min; the delay is drawn between half and the full ceiling.

### Server side

`POST /api/sync` (`src/server/domain/sync.ts`):

1. The `route()` wrapper validates the session and the active staff membership at the time of the request, so a disabled staff member or a suspended shop is refused here.
2. The device is recorded or updated in `sync_devices` (version, reported queue size, oldest pending), including when the version is refused.
3. A protocol outside `[MIN_SYNC_PROTOCOL, SYNC_PROTOCOL]` is refused with `VERSION_MISMATCH` (426) before anything is applied.
4. For each operation, in order:
   - Fingerprint the payload (device time and device id excluded).
   - If the key was already **applied** with another fingerprint, refuse with `IDEMPOTENCY_MISMATCH` and count it.
   - Otherwise apply it through the same domain service as online. The ledger is idempotent on `(shop, client_operation_id)`; customer creation is idempotent on `customer_accounts.client_operation_id`.
   - Record the outcome in `sync_operations` (status, error code, server ids, receive count).
5. Per-operation results come back as `applied | replayed | rejected | error`.

Customer messages are produced from the ledger's domain events. An offline credit therefore triggers no message until the server has posted it, and exactly one after.

### Idempotency, retries and timeouts

A request whose answer is lost (timeout, connection drop) is never treated as a failure. The operation stays queued with the same `operationId`. The next request either applies it once, or gets the original posting back as `replayed`. Tested: server commits then the answer is lost; the same request delivered twice concurrently; three workers without a shared lock; crash mid-sync. Each case yields one ledger row.

### Conflicts

Nothing is overwritten. A refusal leaves the server state untouched and the operation in `conflict` with its code. The Sync Center shows one plain sentence and only the actions that make sense:

| Code | Sentence (EN) | Actions |
|---|---|---|
| DUPLICATE_CUSTOMER | an account with this phone number already exists | View existing customer · Use this customer (re-targets waiting operations) · Remove |
| SIMILAR_CUSTOMER | a customer with a very similar name exists | It is {name} · Create anyway · Remove |
| CREDIT_LIMIT_EXCEEDED | the limit changed while offline | Add anyway (owner, online, with reason) · Send again · Remove |
| ACCOUNT_INACTIVE, AMOUNT_EXCEEDS_BALANCE | account restricted / payment larger than what is owed | Send again · Remove |
| FORBIDDEN | no longer allowed; ask the owner | Remove |
| NOT_FOUND, ALREADY_REVERSED, IDEMPOTENCY_MISMATCH, VALIDATION, DEPENDENCY_* | as worded | Remove |
| UNCONFIRMED_OWNER (v1 record) | saved by an earlier version: is it yours? | Yes, send it · Remove |

"Remove" sets the operation to `cancelled` (kept 7 days); it was never posted. Financial conflicts always go through the ledger. For example, if the device saw 500 and another device made it 700, an offline +200 posts as a +200 ledger row, giving 900. Nothing writes 700.

### Balances on screen

The customer profile, the confirmation sheet and the pending screen show three figures: the confirmed balance (from the server), the pending operations on this phone (+/−) and an estimate after sync. Only the first is ever called a balance. Search results served from the offline cache are labelled "last known list and balances, not current".

### One runner, many tabs and devices

- Within a tab, one run at a time.
- Across tabs and windows, the Web Locks API (`kredi-sync:<owner>`, released by the browser if a tab dies) where available. Otherwise an IndexedDB lease with compare-and-set in one readwrite transaction, renewed every 10 s and expiring after 30 s.
- Tabs tell each other to re-read through a `BroadcastChannel`.
- Even without any lock, server idempotency keeps one posting per operation (tested).
- Multiple devices of one shop each keep their own queue; the ledger orders their postings. No device holds its own balance.

### Device identity

A random 32-character id generated at install (the Phase 2 id is reused if present). It is sent with each sync request and recorded in `sync_devices` per user and shop with the app version, protocol, local schema version, reported queue size, oldest pending time and last sync. No hardware identifiers, no fingerprinting.

### Versions

`src/lib/sync-protocol.ts`: `APP_VERSION` (= package.json, checked by a test), `SYNC_PROTOCOL` 2, `MIN_SYNC_PROTOCOL` 1, `LOCAL_SCHEMA_VERSION` 2. Protocol 1 (Phase 2–5 clients: credit, payment and cash sale by server account id) is still accepted. Customer creation, reversal and `accountRef` require protocol 2. An incompatible device is told to update, and its queue stays intact.

### Local schema migrations

Each IndexedDB upgrade runs in a single versionchange transaction. If it fails, the browser keeps the previous version and its data. v1 → v2 copies every `pending_operations` record into `operations`, then deletes the old store in the same transaction:

- Ids, amounts, results and order are kept.
- Owner becomes `legacy`, because v1 did not record who made an operation.
- Unsent v1 records become `conflict / UNCONFIRMED_OWNER` and are never sent silently.
- A v1 record is shown only after the server confirms its customer belongs to the signed-in shop.

Tested with a real v1 database (fake-indexeddb) and observed in the browser.

### Service worker and offline fallback

`public/sw.js`, registered as `/sw.js?v=<APP_VERSION>`. It is enabled in production builds; in development only with `localStorage.kredi_sw = "1"`.

- `/_next/static/*` (content-hashed): cache first.
- Page navigations: network first; on failure, the cached `/offline` document.
- **Never cached**: `/api/*`, page HTML, React Server Component payloads, anything cross-origin.
- `/offline` is one self-contained HTML document: inline style and script, strings from the three dictionaries, no build chunks, no data of its own. It reads the signed-in owner's operations from IndexedDB, shows each one's status and OP reference, puts the operation from a `/m/pending/<id>` URL first, and follows the locale cookie (RTL for Arabic).
- On update, a new version installs, takes control and deletes only the previous `kredi-*` caches. The worker contains no IndexedDB code, so an update cannot touch queued operations.

### Logout and shared phones

The merchant is warned before signing out with unsent work. On sign-out:

- The user's read cache and queued analytics are deleted, and `currentOwner` is cleared.
- The user's operations stay on the device, scoped to `userId:shopId`. They are invisible to anyone else and are sent when that same user signs in again.
- Nothing financial is deleted by a logout.

### Observability

- **Logs:** `sync.batch` (counts, ms, reported queue size), `sync.idempotency_mismatch`, `sync.version_mismatch`, `sync.operation_error`.
- **Admin metrics** (`/api/admin/metrics` → `sync`): operations received, applied, rejected, conflict rate, retried operations and retry count, idempotency mismatches, average and maximum sync delay (received − recorded on device), devices, reported queue total and largest, oldest pending age, devices on another protocol.
- **Alerts:** `sync_large_queue` (≥ 200 on a device), `sync_oldest_pending` (> 24 h), `sync_repeated_financial_failures` (a money operation refused ≥ 5 times), `sync_conflict_rate` (> 20 % with ≥ 20 operations in an hour), `sync_idempotency_conflicts`, `sync_unexpected_duplicates` (applied and received ≥ 3 times), `sync_version_mismatch`.
- **Admin diagnostics** (platform admins only): `GET /api/admin/sync?operationId=&deviceId=&shopId=&status=`, `GET /api/admin/sync/devices?deviceId=&shopId=`, and a section on `/admin`. Read only: retrying is a device action.

### Cache policy

| Data | Where | Freshness |
|---|---|---|
| UI, translations, build assets | JS bundle / service worker static cache | per build (hashed URLs) |
| Customer names + last known balance/limit | IndexedDB `cache` | refreshed on every list/search; replaced by the server's balance after a posting, or dropped; never shown past 7 days; labelled "last known" offline |
| Balances, payment status, credit limits, authorization | server only | re-read on every screen and in the confirmation sheet (`/api/accounts/:id`); never cached as truth |
| Session | HttpOnly cookie | server-side expiry (30 days) plus the 72 h offline recording window |

Invalidation: after a synced credit, payment or reversal, the cached balance of that account is replaced by the ledger's `balanceAfterMinor`, then `router.refresh()` re-reads server pages. A permission change takes effect on the next request, because membership is loaded per request and never cached on the device.

## Administration (Phase 7)

KREDI's platform administration console (`/admin`) provides full operational oversight, customer support, merchant lifecycle governance, and financial reconciliation. It is built strictly on server components and forms with no client-side state manipulation.

```
Admin Operator (Browser)
       │
       ▼
Admin Gate: requireAdminPermission(actor, perm) (src/server/admin/core.ts)
       │
       ├── Step-Up Verification (≤ 10 min, OTP re-proved) for High-Risk Actions
       ├── Role-Based Access Control (7 distinct roles in platform_admins)
       │
       ▼
Admin Feature Services (src/server/admin/*)
  ├── merchants.ts      ── Lifecycle transitions (active, restricted, suspended, etc.)
  ├── customers.ts      ── Support views (masked PII, audited access)
  ├── transactions.ts   ── Global search, two-person rule correction requests
  ├── sync.ts           ── Offline queue diagnostics & operator retries
  ├── support.ts        ── Support cases & timeline events (append-only)
  ├── incidents.ts      ── Platform incident tracking & status updates
  ├── flags.ts          ── Feature flag states (typed registry)
  ├── settings.ts       ── Platform runtime configuration (typed registry)
  ├── health.ts         ── Subsystem status (API, DB, payments, sync, notifications)
  ├── exports.ts        ── Async background export jobs (UTF-8 BOM CSV)
  └── reporting/        ── Financial & operational metrics calculated from ledger
       │
       ▼
Audit Engine (src/server/domain/audit.ts)
  └── Writes immutable audit_logs records with actor, IP, action, before/after diffs
```

### 1. Platform Roles & RBAC Matrix

Legacy `users.is_platform_admin` is replaced by `platform_admins` with 7 least-privilege roles (`src/server/admin/rbac.ts`):

| Role | Primary Responsibility | Key Permissions | PII Exposure |
|---|---|---|---|
| `platform_owner` | Full platform administration | All permissions; manages other admins, system settings | Full PII |
| `platform_admin` | Operational administration | Merchant lifecycle, shops, staff, flags, sync retries | Masked |
| `financial_admin` | Ledger oversight & corrections | Approves corrections, financial reports, payment reconciliation | Masked |
| `compliance_admin` | Regulatory & audit governance | View audit logs, security events, disputes, full data export | Full PII |
| `support_lead` | Escalations & customer support | Re-opens support cases, initiates corrections, views PII | Full PII |
| `support_agent` | Front-line merchant & customer help | Views merchants, shops, tickets; answers cases | Masked |
| `analytics_admin` | Business intelligence & reporting | Views reports, dashboard KPIs, non-PII metrics | No PII |

Admin sessions are strictly capped at 12 hours.

### 2. Step-up Verification

Actions classified as high risk (merchant restriction/suspension/reactivation, staff disabling, modifying platform settings or feature flags, granting/revoking admin roles) require recent re-authentication (`reauthenticated_at` within 10 minutes). When expired, the admin must re-enter a fresh OTP sent to their registered phone number.

### 3. Two-Person Rule for Corrections

To preserve financial integrity:
1. An admin with `transaction.correct` initiates a correction request with reason and evidence.
2. An independent second admin reviews and approves or rejects the request via `/admin/corrections`.
3. The database enforces `CHECK (requester_user_id != approver_user_id)` on `admin_approvals`.
4. When approved, the ledger engine executes `reverseTransaction` with `source = 'admin_correction'`.

### 4. Merchant Lifecycle Governance

Merchants progress through an explicit state machine (`merchants.status`):
- `pending`: Registered; waiting for administrative activation.
- `active`: Full platform and merchant app access.
- `restricted`: Merchant in arrears or under review. New credit issuance is blocked; existing debt collection and online repayments remain enabled.
- `suspended`: Temporarily blocked due to security or compliance incidents.
- `deactivated`: Merchant requested account closure. Final state.
- `rejected`: Onboarding application denied. Final state.

### 5. Reporting and Exports

- **Ledger-Ground Truth**: Financial reports (`src/server/reporting/index.ts`) query `ledger_transactions` and `customer_accounts.balance_minor`. Product analytics are never used for financial metrics.
- **Asynchronous Jobs**: Large exports run in the background via `export_jobs`.
- **Excel Compatibility**: CSV files are prefixed with UTF-8 BOM (`\uFEFF`) to prevent corrupting Arabic/French characters in desktop spreadsheet applications.

---

## Production Hardening & Security Architecture (Phase 8)

### 1. Database-Level Financial Immutability
In addition to application-level append-only logic, the database engine executes PostgreSQL triggers:
- `prevent_ledger_mutation`: Automatically rejects any `UPDATE`, `DELETE`, or `TRUNCATE` issued against `ledger_transactions` with code `KREDI_IMMUTABLE`.
- `prevent_audit_mutation`: Enforces strict immutability on `audit_logs`.
- Non-negative balances are guarded by `CHECK (balance_minor >= 0)` on `customer_accounts`.

### 2. Operational Log Sanitization
Structured JSON logging (`src/server/log.ts`) employs recursive sanitization using regex mask `SENSITIVE_KEY_RE = /^(password|otp|code|token|secret|authorization|cookie|card|cvv|api_?key)/i`. Under no circumstance are plain-text OTPs, tokens, or session secrets output to server logs or traces.

### 3. Dual Health & Readiness Probes
The `/api/health` route implements zero-leakage container orchestration probes:
- Default `GET /api/health`: Liveness probe returning 200 `{ data: { ok: true } }` without touching backend storage.
- `GET /api/health?ready=1`: Readiness probe executing `SELECT 1` on the PostgreSQL pool. If the database is disconnected, it responds with status 503 `{ error: { ok: false, ready: false } }` without leaking network topology or database credentials.

### 4. Defense-in-Depth Security Headers
Configured across all Next.js routes:
- HSTS with 2-year duration, subdomains, and preload (`max-age=63072000; includeSubDomains; preload`).
- Content Security Policy (CSP) restricting frame embedding and script injection.
- X-Content-Type-Options: `nosniff`.
- X-Frame-Options: `DENY`.

---

## Controlled Pilot, Analytics & Support Architecture (Phase 9)

### 1. Pilot Cohort & Feature Flagging Architecture
- **Pilot Cohorts (`pilot_cohorts`)**: Enables grouping merchants and shops into isolated pilot test batches (`PILOT-CAS-01`, `PILOT-RAB-01`) with controlled lifecycle progression (`INVITED` -> `ONBOARDING` -> `ACTIVE` -> `PAUSED` -> `COMPLETED` -> `EXITED`).
- **Targeted Flags**: Evaluated dynamically based on environment, cohort membership, shop ID, role, and deterministic percentage hash (DJB2) without application redeployment.
- **Tenant Safety**: Cohort management cannot bypass tenant isolation; merchants operate strictly within their authenticated tenant boundaries.

### 2. Privacy-Conscious Telemetry & 6-Milestone Activation
- **Zero Financial Leakage**: Telemetry pipeline strictly whitelists safe metadata keys. Financial amounts, account balances, and authentication credentials are completely excluded.
- **Activation Funnel**: Automated evaluation of the 6 core milestones required for operational merchant activation: (1) Account Created, (2) Shop Configured, (3) Customer Added, (4) First Credit Posted, (5) First Payment Posted, and (6) First Successful Offline Sync.
- **Authoritative Ledger Metrics**: All high-level financial metrics (total credit, repayments, outstanding balances, reversal rates) are computed directly from `ledger_transactions` and `customer_accounts`.

### 3. Support Operations & Automated Data Quality
- **In-App Feedback & Diagnostics**: Direct merchant reporting route (`/api/m/feedback`) with zero-leakage diagnostic capture (app version, OS, device model, network state, last sync timestamp).
- **Merchant Health Monitoring**: Automated operational health classification (`healthy`, `attention_needed`, `at_risk`) based on sync queue age, open support tickets, and reversal ratios.
- **Automated Data Quality Audits**: Non-mutating audit routines (`src/server/reporting/data-quality.ts`) checking 6 financial invariants: balance non-negativity, ledger-to-account sum equality, currency correctness, sync queue deduplication, and orphaned record detection.

---

## Growth, CRM, Referrals & Business Intelligence Architecture (Phase 11)

### 1. Merchant Lifecycle & CRM Engine
- **Deterministic 10-State Progression**: Evaluates merchants across `LEAD`, `INVITED`, `REGISTERED`, `ONBOARDING`, `ACTIVATED`, `ACTIVE`, `AT_RISK`, `DORMANT`, `CHURNED`, and `REACTIVATED`. Transition criteria are strictly rule-based and derived from database invariants (shop setup, customer creation, ledger entries, and sync timestamps).
- **Diagnostic Merchant Health Score (0-100)**: Evaluates operational engagement (activity recency, 30-day transaction volume, active customer count, repayment recording ratio, and sync queue health). Health scores are strictly operational diagnostics for customer success and support staff; they never determine borrowing limits or customer creditworthiness.
- **Customer Success Tasks & Notes**: Internal CRM tools allowing customer success operators to maintain audited notes, assign account owners, and manage resolution tasks (`OPEN`, `IN_PROGRESS`, `WAITING`, `COMPLETED`, `CANCELLED`).
- **Queryable Segmentation**: Dynamically segments merchants into distinct, non-overlapping cohorts (`new_merchants`, `activated`, `highly_active`, `low_activity`, `dormant`, `at_risk`, `churned`, `referred`) for targeted success interventions.

### 2. Anti-Fraud Referral Engine & Activation Milestone Qualification
- **Human-Friendly Referral Generation**: Generates collision-resistant codes (`KREDI-XXXXXX`), WhatsApp click-to-chat links, SMS templates, and secure QR referral tokens.
- **Multi-Signal Anti-Fraud Suite**: Validates incoming referrals against three critical fraud scenarios:
  1. *Self-Referral Prevention*: A merchant cannot refer themselves or shops they own/operate.
  2. *Duplicate Attribution Prevention*: A referee shop can only be referred once in its lifetime.
  3. *Circular Referral Loop Prevention*: Prevents mutual collusion chains (e.g., Merchant A refers Merchant B who refers Merchant A).
- **Milestone-Gated Qualification**: Referral qualification strictly requires the referee to complete the full 6-milestone merchant activation check (`checkMerchantActivation`). Rewards cannot be unlocked by simple registration.
- **Auditable Concessions**: Rewards are stored as promotional subscription credits or discounts with full audit trail entries. Ledger balances, cash accounts, and credit limits are strictly untouchable.

### 3. Campaign Attribution & Marketing Consent Architecture
- **UTM Tracking**: Ingests campaign attribution (`utm_source`, `utm_medium`, `utm_campaign`, `utm_content`) during onboarding without capturing customer PII or transaction details.
- **Strict Consent Separation**: Differentiates transactional service notifications from promotional marketing communications. Marketing campaigns require explicit opt-in (`marketing_consents`), and unsubscribes are immediately honored across all channels.

### 4. Announcements & Safe Experimentation Engine
- **Targeted In-App Announcements**: Configurable announcements filtered by cohort, subscription plan, lifecycle stage, and language (English, French, Moroccan Arabic with RTL).
- **Safe Deterministic Variant Allocation**: DJB2 hashing on user ID assigns users to experiment variants without tracking cookies. Non-financial safety invariants ensure experimentation never touches ledger calculations, balance formulas, or security rules.

### 5. Business Intelligence & Regional Analytics
- **Authoritative BI Dashboards**: Computes Daily Active Merchants (DAM), Weekly Active Merchants (WAM), Monthly Active Merchants (MAM), retention cohorts, and churn rates.
- **12 Moroccan Economic Regions**: Aggregates merchant distribution and activity across Morocco's 12 official administrative regions without capturing GPS coordinates or customer locations.
- **Zero Financial Coupling**: BI and analytics queries read from dedicated aggregation routes; telemetry failures or reporting latency never impede the execution of core financial transactions or offline synchronization.



## Intelligence, automation & operational AI (Phase 12)

Details: [AI_ARCHITECTURE.md](AI_ARCHITECTURE.md), [INTELLIGENCE_ENGINE.md](INTELLIGENCE_ENGINE.md), [ANOMALY_DETECTION.md](ANOMALY_DETECTION.md), [AUTOMATION_ENGINE.md](AUTOMATION_ENGINE.md).

```
ledger / operational tables ──► src/server/intelligence/*  (SQL rules, versioned)
                                   │
            ┌──────────────────────┼─────────────────────────────┐
            ▼                      ▼                             ▼
   merchant insights        anomaly records               assistant (ai/*)
   daily summary            (review by admin)             rules → [optional model classifier]
   customer facts           churn / clusters / forecast   → permissioned shop-scoped tool
            │                      │                             │
            ▼                      ▼                             ▼
   links to records         existing admin workflows      answer = i18n key + DB values
                            (suspend, correction,          proposal → merchant confirms →
                             incident, case update)        POST /api/accounts/:id/payment
```

- **Never writes money.** `src/server/intelligence` writes only `intelligence_anomalies`, `reminder_policies`, `ai_usage_events`, the notification outbox (through `enqueueNotification`) and the audit log; a test scans the source.
- **Flags** (closed registry, server-enforced): `merchant_insights` (on), `smart_reminders` (on), `automated_reminders` (off), `merchant_assistant` (off), `anomaly_detection` (on, platform), `ai_model_provider` (off, platform).
- **Settings**: `insights_max_visible`, `ai_daily_requests_per_shop`, `ai_daily_budget_micros`, `ai_model`, `ai_allowed_tools`, `ai_usage_retention_days`, `ai_logging_level` (owner, step-up, audited).
- **Scheduler**: `POST /api/internal/intelligence` (anomalies → automated reminders → AI usage retention), each step isolated.
- **Admin**: `/admin/intelligence` (`intelligence.view`), review (`intelligence.review`), AI usage (`ai.view`); case assistant panel on `/admin/support/:id`.
- **Merchant**: insights panel on home (below Credit / Payment), facts on the customer page, `/m/assistant` (flag), `/m/more/reminders` (owner).
- **Manual reminders** now go through the same reminder policy as automated ones.

## Organizations, regions and multi-shop (Phase 13)

Details: [MULTI_TENANCY_ARCHITECTURE.md](MULTI_TENANCY_ARCHITECTURE.md), [AUTHORIZATION_SCOPE_MODEL.md](AUTHORIZATION_SCOPE_MODEL.md), [MULTI_SHOP_ARCHITECTURE.md](MULTI_SHOP_ARCHITECTURE.md).

```
user ─ session(active_shop_id) ─┬─ staff_members(shop, role)   → loadMerchantContext → /m, /api/accounts…, /api/sync
                                └─ organization_members(org, role, region?) → orgContext → /org, /api/org/:orgId/…
merchants (= organization) ─ regions ─ shops ─ customer_accounts ─ ledger_transactions
```

- Organization roles administer and see aggregates; operating a shop always needs a staff membership there.
- `src/server/org/`: `scope.ts` (role × scope, NOT_FOUND outside scope, `org.denied` audit), `entitlements.ts` (the only place plan limits are decided), `shops.ts` (switcher, create shop/region, revocation helpers), `members.ts` (invitations, transfer, offboarding), `reports.ts` (shop/region/org report from the ledger, billing view, scoped audit).
- Sync: `shopId` in every request must equal the session's shop; revoked devices refused; the device keeps such operations queued.
- Billing account = organization; `past_due`/`cancelled`/`paused` blocks growth only.
