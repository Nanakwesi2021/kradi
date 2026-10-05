# KREDI Morocco: Phase 6 report (offline-first sync and reliability)

Date: 2026-10-05 · Version 0.6.0 · Architecture: [architecture.md](architecture.md#offline-sync-phase-6) · Decisions: ADR-022 to ADR-032 in [decisions.md](decisions.md)

Every "Result" below names the test or the browser observation it comes from. Where something was not verified, the report says so.

## 1. Audit of Phases 1–5 (before any Phase 6 change)

Starting point: tsc, eslint and 182 tests green. Searched for offline, sync, queue, pending, retry, cache, serviceWorker, indexedDB, localStorage, idempotency, conflict, network and reconnect.

| # | Finding | Severity | Phase 6 outcome |
|---|---|---|---|
| A1 | The IndexedDB queue had **no owner**. After a sign-out, the next person signed in on the same phone would see the previous user's queued operations and send them under their own session. | Critical (financial / privacy) | Fixed: owner `userId:shopId` on every record; logout flow (§40); v1 records quarantined (ADR-032) |
| A2 | "failed" operations were retried forever, with no jitter | High | Bounded at 5 server failures, jittered backoff (ADR-026) |
| A3 | A flush marked *every* pending operation "syncing" but sent only 25 | Medium | Engine batches only what it sends |
| A4 | No cross-tab lock: two tabs flushed the same operations at once. Only server idempotency prevented duplicates | High | Web Locks + IndexedDB lease; tested both with and without a lock |
| A5 | Customer creation could not be queued, and was **not idempotent** (a retried creation answered DUPLICATE_CUSTOMER) | High | `customer_accounts.client_operation_id` + replay |
| A6 | Network state was the browser flag + `/api/health` probe; "online but API dead" was only detected by money screens | Medium | Network state engine fed by every API call (§4) |
| A7 | No service worker or PWA: a refresh without network showed the browser's error page | Medium | Minimal service worker + self-contained offline page (ADR-030) |
| A8 | Product events were dropped offline | Low | Separate bounded analytics queue |
| A9 | No server record of offline operations or devices; no sync metrics, alerts or admin view | Medium | `sync_operations`, `sync_devices`, metrics, 7 alerts, admin endpoints |
| A10 | No protocol, app or local schema version; no local migration path | Medium | `src/lib/sync-protocol.ts`; IndexedDB v1 → v2 migration |
| A11 | Phase 5: on-screen amounts used a fixed "," decimal mark in English ("160,00 MAD" next to "840.00"). Found during Phase 6 browser QA | Medium (i18n) | Fixed + regression test |
| A12 | Phase 5 left undone: `package.json` still 0.4.0; payments, notifications, i18n and provider-research documents and the Phase 5 report were not written | Process | Version and changelog fixed; documents still outstanding (§ Partially completed) |
| A13 | Dev database: the dev SMS outbox shows OTP requests at 10:30 and 10:37 today for two numbers that this session did not use. Same pattern as the Phase 4 note | Unknown | Recorded, not acted on. Check who else uses this dev server |

Phase 3 ledger, Phase 4 workflows and Phase 5 payments were not modified, except: `createCustomer` accepts an optional operation id; the reversal schema is shared with sync; the Money component decimal fix.

## 2. Evidence (§63)

Test files are under `tests/phase6/`. Browser QA ran in the built-in browser at 375 × 812 against the dev server.

### Network

| Check | Result |
|---|---|
| Online | Credit through the confirm sheet posted immediately (balance re-read "checked at 11:04"). `network-sw.test.ts` › online → offline → reconnecting → online |
| Offline | Browser, with the **server process stopped**: the credit was confirmed, the operation stored, `/m/pending/<id>` served by the service worker fallback listing "Ahmed Benali · Saved on this phone only · OP-8322C6-000003 · +160.00 MAD". In-app, with the API cut: the Arabic banner "1 operation saved on this phone, waiting for connection" |
| Slow network | `network-sw.test.ts` › slow answers / timeouts / 5xx within a minute → **degraded**, recovers. Not throttled in a real browser |
| Intermittent | `sync.test.ts` › network on and off repeatedly: 30 operations, requests alternately dropped before the server, answered then lost, and delivered → 30 ledger rows, balance exact |

### Queue

| Check | Result |
|---|---|
| Operation created | Browser: `OP-8322C6-000003`, state `queued`, 16 000 minor, owner-scoped (read back from IndexedDB) |
| Operation persisted | Same record read with a separate IndexedDB connection; `local-db.test.ts` › saved before closing → identical after reopening |
| Restored after refresh | Browser: reloaded `/m/pending/<id>` twice with the server down (EN, then FR, then AR): the operation listed each time |
| Restored after restart | `local-db.test.ts` (close database → reopen); browser: server stopped and restarted twice, then the operation synced. A real device reboot was **not** tested |

### Synchronization

| Check | Result |
|---|---|
| Successful sync | Browser: after the restart, "1 operation sent"; Sync Center "Confirmed K-6Y65VNSY"; ledger has exactly one row `K-6Y65VNSY 16000 offline_sync`, balance 160.00. Arabic in-app run: "العملية تأكّدات K-3S9LRWW5" |
| Failed sync | `sync.test.ts` › server errors: 5 attempts with growing jittered delays → `failed`, kept |
| Retry | Same test; the engine retries only after the backoff; "Send again" resets the budget (SyncProvider `retry`) |
| Conflict | `sync.test.ts`: limit lowered 1 000 → 500 (CREDIT_LIMIT_EXCEEDED, nothing posted); duplicate phone (conflict with the existing customer, dependent credit waits, "use this customer" → posted to the existing account); similar name → "create anyway" accepted; cancelled customer → its credit becomes DEPENDENCY_CANCELLED (visible, not dropped); reversal already done by another device → ALREADY_REVERSED |

### Financial integrity

| Check | Result |
|---|---|
| Duplicate prevention | `sync.test.ts` › same request delivered twice concurrently → 3 operations, 3 rows; key reused with another amount → IDEMPOTENCY_MISMATCH, 1 row, mismatch counted |
| Timeout recovery | `sync.test.ts` › server commits, answer lost → op stays `queued` (attempts 0, networkAttempts 1); retry → `replayed`, **1** ledger row, `receive_count` 2 |
| Concurrent sync | Two tabs with a shared lock → one run `busy`; three workers without a lock → 8 operations, 8 rows; `local-db.test.ts` › lease lock: never two holders, a dead tab's lease expires |
| Balance integrity | Device saw 500, another device made it 700, offline +200 → **900** through the ledger (`balanceAfterMinor` 90 000); never written as 700 |
| Crash during sync | Run killed after the server applied the operation (record left `syncing`) → reopened → recovered, `synced`, 1 row |

Mutation checks: disabling crash recovery failed the crash test; disabling the customer-creation replay failed the dependency test. Both were restored.

### Multi-device

| Check | Result |
|---|---|
| Device A | Owner device `deviceAAAA01`: +200 credit |
| Device B | Staff device `deviceBBBB02`: −100 cash payment, synced at the same time |
| Concurrent operation | Final balance 200 (100 + 200 − 100) from the ledger; both devices in `sync_devices` with last sync and queue size |

### Security

| Check | Result |
|---|---|
| Local data | `local-db.test.ts`: no token, OTP, password or secret in any store; a second user lists nothing of the first; cache keeps no phone numbers |
| Logout | `local-db.test.ts`: logout clears that user's cache and analytics, keeps their operations, clears `currentOwner`. UI warns "N operations are not sent yet… Nobody else using this phone can see them" (MerchantLogout). Browser: the foreign v1 record "فاطمة الزهراء +50,00" was visible to a new merchant before the fix, hidden after it |
| Session expiration | `sync.test.ts`: expired session → sync stops `auth`, op stays `queued`; after signing in again, posted once. Offline recording window 72 h (`OFFLINE_GRACE_MS`, enforced in `enqueue`) is **not** covered by an automated test |
| Authorization | `sync.test.ts`: staff disabled while offline → refused, kept as conflict, 0 rows; another shop's account id → NOT_FOUND, 0 rows; owner override never replayed; non-cash payment, unknown kinds and operations without an idempotency key → VALIDATION; admin sync endpoints → 403 for merchants |
| Service worker | `network-sw.test.ts`: `/api/*`, RSC payloads, page HTML and cross-origin requests never cached; activation deletes only old `kredi-*` caches; no IndexedDB in the worker |

### Languages

| Check | Result |
|---|---|
| English | Browser: Sync Center, pending, offline page ("KREDI cannot be reached right now") |
| French | Browser: offline page ("KREDI est injoignable pour le moment … EN ATTENTE · 1 … +160,00 MAD") |
| Arabic | Browser: banner, confirm sheet, "تسجّلات بلا ريزو" pending screen with confirmed 160,00 / pending +50,00 / estimate 210,00, "العملية تأكّدات", Sync Center |
| RTL | Browser: `<html dir="rtl" lang="ar">` on the offline page; banner icon and chevron mirrored in the app; amounts isolated LTR |
| Completeness | `phase5/i18n.test.ts` (unchanged, passing): 752 keys in each of en/fr/ar (94 in `offline`), identical placeholders, Arabic strings contain Arabic, no hard-coded JSX text |

### Performance (§61)

Engine numbers use an instant idempotent server; "server" numbers go through the real route on PGlite. All are from the final full run (24 files in parallel) and are slower than an isolated run (isolated: 10 000 ops in 4.7 s, longest run 410 ms).

| Queue | Result |
|---|---|
| 10 operations | engine 8 ms, 1 request |
| 100 operations | engine 51 ms, 4 requests; server 5.1 s (51 ms/op) |
| 1 000 operations | engine 277 ms, 40 requests, +14 MB heap; server 26.7 s (27 ms/op) |
| 10 000 operations | engine 15.0 s in 10 runs of ≤ 1 000 operations (longest 1.5 s, async, the UI is not blocked by one long task), 400 requests, +60 MB heap |

Bottleneck found and fixed: the engine re-read the whole queue for every batch, which is quadratic (10 000 ops took 48 s). It now reads once per run. Database impact is one ledger transaction per operation plus one `sync_operations` upsert. In-browser IndexedDB timings with 10 000 records were **not** measured.

### Production

| Check | Result |
|---|---|
| Build | `next build` exit 0; routes include `/api/sync`, `/api/admin/sync`, `/api/admin/sync/devices`, `/offline` |
| Tests | 24 files passed, 1 skipped (opt-in `PERF=1` scale suite); **232 passed**, 4 skipped |
| TypeScript | `tsc --noEmit` exit 0; ESLint exit 0 |

## 3. Definition of done (§62)

| Item | Status | Item | Status |
|---|---|---|---|
| Network state manager | ✓ | Sync survives refresh | ✓ |
| Offline clearly communicated | ✓ (EN/FR/AR browser) | Sync survives restart | ✓ (app/server restart; device reboot not tested) |
| Local operation queue | ✓ | Duplicate sync prevented | ✓ |
| Financial ops safely queued | ✓ | Timeout recovery | ✓ |
| Idempotency enforced | ✓ | Multi-tab safe | ✓ (tests; not two real browser tabs) |
| Sync engine | ✓ | Multi-device tested | ✓ (server-side test) |
| Retry strategy | ✓ | Local data security reviewed | ✓ |
| Conflict detection | ✓ | Service worker reviewed | ✓ (rules tested; production install not verified) |
| Conflict resolution | ✓ | PWA update safety | ✓ (worker never touches IndexedDB; cache cleanup tested) |
| Customer sync | ✓ | Local schema migrations | ✓ (v1 → v2, test + real browser) |
| Credit sync | ✓ | EN / FR / AR messages | ✓ |
| Payment sync (cash) | ✓ | Arabic RTL | ✓ |
| Reversal sync | ✓ protocol + tests, **no UI** | Financial invariants | ✓ |
| | | Chaos / security tests | ✓ |
| | | Build / TypeScript | ✓ |

"No financial transaction can be silently lost": every path either keeps the operation on the device in a visible state or posts it once. Purge only removes synced operations after 24 h and cancelled ones after 7 days. Logout, app updates and migrations do not delete. One exception, stated plainly: v1 cash sales cannot be attributed, so they stay stored but are not shown (ADR-032; development builds only).

## 4. Final report (§68)

### Completed

Everything in § 2 marked ✓ with a test or browser observation:

- Sync engine, network state engine, IndexedDB v2 with migration, owner scoping, offline customer creation with dependencies.
- Conflict screens and actions, pending and balance views, offline cache, logout policy, analytics queue.
- Service worker and offline page, versioning, server sync records, metrics, alerts and admin diagnostics.
- Translations in three languages with RTL.

### Partially completed

- **Reversal offline**: protocol, server and tests are done; there is no offline correction UI (corrections stay online-only on screen).
- **Service worker in production**: rules unit-tested and verified in the dev server. A production install could not be run here, because production refuses embedded PGlite and needs `DATABASE_URL`.
- **Cold start offline**: shows the offline page with the queue, not the full app. Pages not yet loaded need the network.
- **Real devices and real PostgreSQL**: not tested (no Android/iOS device, no Postgres server in this environment).
- **72 h offline window**: implemented, without an automated test.
- **Phase 5 carry-over**: `docs/payments.md`, `docs/notifications.md`, `docs/i18n.md`, `docs/payment-providers.md`, `docs/messaging-providers.md`, the data-retention note and `docs/PHASE5_REPORT.md` are still not written. The Phase 5 code and tests exist and pass; the changelog now has a 0.5.0 entry.
- **Last successful sync time**: held in memory, so it is reset on reload.

### Not started (deliberately)

- Background Sync API: unsupported on iOS; the app syncs on open, visibility, reconnect and timers.
- Encryption at rest of IndexedDB (ADR-022).
- Full offline app shell (ADR-030).
- Phase 6 §67 items: financing, scoring, marketplace, inventory, loyalty, advertising, cross-merchant debt, lending.

### Offline findings

- A short API loss used to reload into the browser's error page. With the service worker, a failed navigation now shows the queue.
- The offline page originally depended on build chunks and did not hydrate in development. It was rewritten as a single self-contained document, verified offline in all three languages.
- Its title first said "the network is back" when only the server was down. It now says "KREDI cannot be reached right now".

### Sync findings

- Quadratic batch reads, fixed (§ 2 Performance).
- A dependent credit whose new customer was refused in the same request is kept waiting, not refused.
- A refused operation may be resent with a changed payload ("create anyway"), but an applied one may not.

### Financial findings

- No path writes a balance from the device; every queued operation goes through the ledger with its original key.
- Owner override is never replayed.
- Remaining risk: concurrency on real PostgreSQL is not tested. PGlite is single-connection, so the "two workers" tests interleave requests rather than truly running them in parallel on the database.

### Security findings

- A1 (cross-user queue) and the v1 record exposure found in QA are fixed.
- No secrets on the device; the service worker never caches personal responses.
- Residual: IndexedDB is readable by anyone with the unlocked phone and browser profile: names, last known balances, and queued operations (including a new customer's phone until it syncs). Logout clears the cache but not the unsent operations, by design.

### Performance findings

See § 2. The engine is linear. The server path costs about 15–50 ms per operation on PGlite, with one transaction per operation. Batching inside one database transaction was not attempted, because that would couple unrelated operations' failures.

### Files changed

- **New**:
  - Database: `drizzle/0008_phase6_sync.sql`, `drizzle/meta/0008_snapshot.json`.
  - Shared: `src/lib/sync-protocol.ts`.
  - Client: `src/client/offline/{model,engine,network,idb,transport}.ts`, `src/client/offline/ServiceWorker.tsx`.
  - Features: `src/features/offline/{conflicts.ts,localAccounts.ts,PendingBalance.tsx,MerchantLogout.tsx}`.
  - Routes: `src/app/offline/route.ts`, `src/app/api/admin/sync/route.ts`, `src/app/api/admin/sync/devices/route.ts`.
  - `public/sw.js`.
  - Tests: `tests/phase6/{kit.ts,sync.test.ts,local-db.test.ts,network-sw.test.ts,money-render.test.ts,performance.test.ts}`.
  - Docs: `docs/architecture.md`, `docs/roadmap.md`, `docs/PHASE6_REPORT.md`.
- **Rewritten**: `src/client/offline/SyncProvider.tsx`, `src/server/domain/sync.ts`, `src/features/offline/{SyncCenter,PendingReceipt}.tsx`.
- **Deleted**: `src/client/offline/queue.ts` (replaced by model + idb).
- **Modified**:
  - Server: `src/server/db/schema.ts`, `src/server/domain/{customers,operations}.ts`, `src/server/errors.ts`, `src/app/api/sync/route.ts`.
  - Shared: `src/lib/{validation,errors}.ts`, `src/client/api.ts`.
  - Pages: `src/app/m/layout.tsx`, `src/app/m/(flow)/sale/page.tsx`, `src/app/m/(flow)/customers/[id]/page.tsx`, `src/app/m/(tabs)/more/page.tsx`, `src/app/admin/page.tsx`.
  - Features: `src/features/sale/{useMoneySubmit.ts,ConfirmCreditSheet.tsx,SaleScreen.tsx,CustomerPicker.tsx}`, `src/features/customers/{NewCustomerForm,ProfileActions,PaymentScreen}.tsx`, `src/features/owner/RulesForm.tsx`, `src/features/onboarding/OnboardingForm.tsx`, `src/features/shell/MerchantChrome.tsx`, `src/components/ui/Money.tsx`.
  - i18n: `src/i18n/{en,fr,ar}.ts`.
  - Config and docs: `next.config.ts` (no-cache for `/sw.js`), `package.json` (0.6.0, dev dependency `fake-indexeddb`), `package-lock.json`, `README.md`, `CHANGELOG.md`, `docs/decisions.md`, `.env.example` (Phase 5 payment variables).
  - Tests: `tests/phase5/lifecycle.test.ts` (type fix only).

### Database changes

`0008_phase6_sync.sql`:

- `sync_devices`, with a unique index on (device, user, shop) and a (shop, last seen) index.
- `sync_operations`, with a unique index on (shop, operation id), indexes on received time, status and device, and a status check.
- `customer_accounts.client_operation_id` with a unique index on (shop, client_operation_id).

All additive; no data rewritten.

### API changes

- `POST /api/sync`: protocol 2 (see CHANGELOG).
- Error `VERSION_MISMATCH` (426).
- `GET /api/admin/sync`, `GET /api/admin/sync/devices`.
- `GET /api/admin/metrics` gains `sync` and 7 alert ids.
- `GET /offline`.

### Tests added

50 in `tests/phase6`:

- `sync.test.ts` (25): queue → ledger; 5 chaos scenarios; lock and no-lock runners; 4 offline-customer and dependency scenarios; 5 financial conflicts; tenancy; disabled staff; expired session; retry budget; version refusal; protocol rules; multi-device; notifications only after posting; admin diagnostics and alerts.
- `local-db.test.ts` (10): v1 → v2 migration; fresh install; persistence across reopen; concurrent sequence numbers; retention; owner isolation and logout; no secrets; cache invalidation; analytics cap; lease lock.
- `network-sw.test.ts` (8): network states; display statuses; balance view; service worker caching rules, update cleanup and version agreement.
- `money-render.test.ts` (1): decimal mark per language.
- `performance.test.ts` (6): 10 / 100 / 1 000 / 10 000 queued operations, and 100 / 1 000 through the real route.

### Documentation updated

- README.md: links, offline section, layout.
- architecture.md: new; covers the whole sync architecture.
- roadmap.md: new.
- CHANGELOG.md: 0.6.0, plus the missing 0.5.0 entry.
- decisions.md: ADR-022 to ADR-032; ADR-009 marked superseded.

### Next phase

**Production readiness** ([roadmap.md](roadmap.md)). Before any feature work:

1. Run every suite, including the chaos tests, against real PostgreSQL, and load-test `/api/sync`.
2. Do offline QA on real low-end Android and iPhone devices on 3G: service-worker install and update, storage eviction, the 72 h window.
3. Set up staging, backups, error tracking, alert delivery and the notification scheduler.
4. Integrate one real SMS provider.
5. Write the missing Phase 5 documents.

Online payments stay sandbox-only until a provider's UNVERIFIED items are confirmed.
