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

