# Phase 7 handoff (work in progress)

State on 2026-10-05, when work moved to another editor. Nothing below is verified end-to-end yet.

## Done (code written)

- **Migration** `drizzle/0009_phase7_admin.sql`:
  - Roles: `platform_admins` replaces `users.is_platform_admin`; existing admins are backfilled as `platform_admin`.
  - Merchants: `merchant_status` enum (pending/active/restricted/suspended/deactivated/rejected) plus a status reason.
  - Sessions: `reauthenticated_at` and `ip`.
  - New tables: `admin_approvals` (two-person rule enforced by a CHECK), `support_cases` and `support_case_events` (append-only), `incidents` and `incident_events` (append-only), `feature_flag_states`, `platform_settings`, `export_jobs`.
  - `sync_operations` gains `payload` and `admin_retries`.
  - `tx_source` gains `admin_correction`.
  - New audit indexes.
- **Admin core** (`src/server/admin/`):
  - `rbac.ts`: 7 roles and their permissions. The step-up list and the 12 h admin session are defined here.
  - `core.ts`: the authorization gate. Denials are audited.
  - Feature services: `merchants.ts`, `shops.ts`, `customers.ts`, `transactions.ts` (search, detail, two-person corrections through `reverseTransaction`), `sync.ts` (operator retry with the same idempotency key), `ops.ts` (payments and reconciliation classes, notification retry rules, audit search, security events), `support.ts`, `incidents.ts`, `flags.ts`, `settings.ts`, `admins.ts`, `search.ts`, `health.ts`, `exports.ts`.
  - Helpers: `util.ts`, `page.ts`.
- **Reporting:** `src/server/reporting/index.ts`.
- **Process metrics:** `src/server/metrics.ts`, fed by the route wrapper.
- **API:** `src/app/api/admin/**` (about 35 routes), `src/app/api/sync/status`, `src/app/api/status`.
- **UI:**
  - Pages: `src/app/admin/**` (layout plus 23 pages).
  - Components: `src/features/admin/*`.
  - CSS: the "admin console" block at the end of `src/app/globals.css`.
  - Translations: about 554 new `admin.*` keys in each of `en/fr/ar.ts`, and the conflict messages in `src/features/offline/conflicts.ts`.
- **Device catch-up:** `catchUp()` in `src/client/offline/SyncProvider.tsx`.
- **Tests** in `tests/phase7/`, each passing on its own:
  - `rbac.test.ts` (8): role × endpoint matrix
  - `admin-flows.test.ts` (11)
  - `admin-ops.test.ts` (9)
  - `reporting.test.ts` (6)
- **Earlier tests:** Phase 1–6 tests were updated to the role model (`grantAdmin`/`adminSession` in `tests/helpers.ts`) and passed.

## Remaining

1. **Lint cleanup** (7 warnings, 0 errors):
   - Unused `eq` import in `src/server/admin/health.ts`.
   - Unused `users` imports in `tests/financial/ledger-engine.test.ts`, `tests/perf/scale.test.ts`, `tests/phase5/payments.test.ts`, `tests/phase5/receipts-security.test.ts` and `tests/security/financial-security.test.ts`.
   - Unused `const { users } = await import(...)` line in `tests/phase6/sync.test.ts`.
2. **Re-run** `npx vitest run tests/phase5/i18n.test.ts`. Two fixes were applied after its last run: the locale comparison in `AdminAction.tsx` and the ternary in `admin/reports/page.tsx`.
3. **Full gate:** `npx tsc --noEmit`, `npx eslint .`, `npx vitest run`, `npx next build`. If the build complains about stale route types, delete `.next/types` and `.next/dev/types` first.
4. **Browser QA** of `/admin`:
   - English, French and Arabic; RTL; mobile and desktop.
   - Step-up dialog; suspend/reactivate; correction approval with a second admin.
   - Becoming an admin needs a manual row in the database: `INSERT INTO platform_admins (user_id, role, reason) SELECT id, 'platform_owner', 'bootstrap' FROM users WHERE phone = '+212…';`
5. **Admin performance test** (§69): 1k / 10k / 100k merchants and 1M transactions, behind `PERF=1`.
6. **Docs** (§78): `README.md`, `docs/architecture.md` (administration section), `docs/roadmap.md`, `CHANGELOG.md` (0.7.0), `docs/decisions.md` (ADRs for roles, step-up, corrections, exports, flags, MFA not implemented, impersonation not implemented, backup/DR NOT CONFIGURED), `docs/reporting.md` (definitions; the code is in `METRICS` in `src/server/reporting/index.ts`).
7. **Report:** `docs/PHASE7_REPORT.md` with the §76 evidence, the §77 screen audit and the §81 final report.
8. **Version:** set `package.json` and `APP_VERSION` in `src/lib/sync-protocol.ts` to `0.7.0`. A test checks that the two match.

## Known decisions and limits

- **MFA:** not implemented. Step-up re-proves the same phone OTP factor and must not be described as MFA.
- **Impersonation:** not implemented on purpose (§56).
- **Subscriptions:** no model exists, so the subscription field is "not applicable".
- **Exports:** CSV only (opens in Excel). The UTF-8 BOM is added at download because PGlite drops a leading BOM from stored text.
- **Reports:** group by column position (`group by 1`). Parameterised timezone expressions fail Postgres' GROUP BY check.
