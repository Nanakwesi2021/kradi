# Cache strategy (Phase 16 §26–§27)

## Current state (audited)

There is **no shared cache** (no Redis, no memcached), and **no server-side cache of tenant data**. The caches that do exist:

| Cache | What | TTL / invalidation | Failure behaviour |
|---|---|---|---|
| Service worker `kredi-static-<version>` | `/_next/static/*` (content-hashed build assets) | Immutable; a new version deletes the old caches | Network fallback |
| Service worker `kredi-shell-<version>` | The data-free `/offline` page | Replaced on version change | Network fallback |
| IndexedDB customer cache (device) | Customer list/balances last fetched, for offline search | 7 days (`CACHE_MAX_AGE_MS`); shown as "last updated …"; never used to decide a balance on the server | Refetched online; offline shows the stale date |
| React `cache()` per request | Actor, locale, merchant context within one server render | One request | None |
| Process memory | Circuit-breaker state, metrics windows, PGlite handle (development only) | Process lifetime | Reset on restart (safe) |

**Never cached anywhere:** `/api/*` responses (every JSON response is `Cache-Control: no-store`), page HTML, RSC payloads, receipts, and anything belonging to a signed-in person on a shared phone.

## Classification for any future cache

| Class | Examples | Rules |
|---|---|---|
| Safe to cache | Static assets, public status, translations, plan catalogue | CDN or memory; TTL ≥ 5 min; content-hashed where possible |
| Careful | Feature flags, platform settings, merchant/shop configuration, permission matrix | TTL ≤ 30 s, or invalidate on write. On cache failure, read the database. Never cache a *denial* longer than an *allow*. Role changes (staff removed, owner revoked) must take effect within the TTL; for removals, prefer no cache. |
| **Never authoritative** | Ledger rows, balances, posted payments, payment status, authorization decisions, idempotency results, rate-limit counters | May be cached only for display, with "as of" shown. Every write path reads the database under a row lock. |

## Balances: the one "cache" in the money path

`customer_accounts.balance_minor` is a materialised balance, updated **in the same transaction** as the immutable ledger row that changes it, under the account row lock. It is therefore never stale relative to committed data. Its safety net:
- the per-row running balance `balance_after_minor` chained by `account_seq`;
- DB triggers that reject updates to ledger rows;
- the integrity monitor, which compares the cached balance with the ledger sum and walks the chain for every active account every 15 minutes and for all accounts nightly. Any drift becomes a critical finding and is **never auto-corrected** (DATA_INTEGRITY_MONITORING.md).

Measured on 100,000 accounts and 2,000,000 ledger rows: see the Phase 16 report ("integrity_full_run").

## Cache failure testing (§27)

Not applicable today: no server cache exists to fail. On the device:
- a service-worker update never touches IndexedDB (tested in `tests/phase6/network-sw.test.ts`);
- the 7-day expiry of cached customers is enforced in `src/client/offline/idb.ts` but is **not covered by a dedicated test** (P3).

When a shared cache is introduced, it must ship with tests for:
- unavailable → database path;
- stale → bounded by the TTL, with money paths unaffected;
- corrupt value → schema-validated on read, discarded;
- eviction and restart → cold start, no errors.
