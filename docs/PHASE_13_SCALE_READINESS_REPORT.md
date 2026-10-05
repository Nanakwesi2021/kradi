# Phase 13 — Scale Readiness Report

Date: 2026-10-05 · Version 0.13.0 · Uncommitted on top of `298a4c3` (with the uncommitted Phases 8–12).

## Executive status

**READY** for multi-shop merchants and small merchant groups (organizations, regions, scoped roles, multi-shop offline) on the evidence below.
**NOT READY** for: self-serve paid plans (no payment collection: Phase 10 gap), enterprise API keys / webhooks (not implemented by decision), customer import and opening balances (not implemented; ADR required), organizations above ~100 shops without the planned daily aggregates (report latency).

**GO / NO-GO: GO** — none of the §88 stop conditions is present (table at the end).

## Audit before implementation (§3)

| Area | Found in the repository |
|---|---|
| Tenant | `merchants` (owner, lifecycle status). Already one-to-many with `shops`; onboarding enforced one shop per person |
| Shop / staff | `shops.merchant_id`; `staff_members (shop_id, user_id, role owner|manager|staff, status)` |
| Customer | `customers` (phone only, no name, no shop data) + `customer_accounts` per shop (name, balance, limit) — already a correct cross-shop model |
| Ledger | `ledger_transactions.shop_id` + composite FK `(account_id, shop_id)`; immutable; chain-verified |
| Authorization | session → actor; `loadMerchantContext` = first active membership; staff permission matrix; admin RBAC (Phase 7) |
| Offline | queue keyed `userId:shopId` on the device; server took the shop from the session only |
| QR | already shop-scoped (foreign QR = QR_INVALID) |
| Billing / entitlements | two tables only (Phase 10 not implemented); no enforcement anywhere |
| Feature flags | closed registry, platform / shop / cohort (Phase 7, 9) |
| AI | shop-scoped tools through `MerchantContext` (Phase 12) |
| Deployment | no Dockerfile / CI config; `scripts/migrate.ts` referenced but missing |

## Architecture

- **Organization** — the existing `merchants` row (ADR-059); country MA, currency MAD enforced by CHECK; states ACTIVE / SUSPENDED (incl. restricted) / ARCHIVED (deactivated) with defined effects (ORGANIZATION_MODEL.md).
- **Region** — optional `regions` per organization; a shop in at most one region (same-organization composite FK).
- **Shop** — unchanged isolation; new shops via `POST /api/org/:id/shops` within plan limits.
- **Staff** — shop roles unchanged; organization roles `org_owner`, `org_admin`, `regional_manager` (region-scoped), `org_finance`; invitations with fixed role and scope; transfer; offboarding.
- **Customer** — one person, separate account per shop, never merged; organization roles never see customer-level data.

## Security

| Check | Result | Test |
|---|---|---|
| Organization IDOR (5 read endpoints + create shop with a foreign org id) | 404, audited `org.denied` | `security.test.ts › organization A cannot read organization B` |
| Shop / region IDOR in report filters | 404 | `› report filters cannot reach…`, `› regional manager…` |
| Customer IDOR across shops (account, search, credit, QR, assistant) | 404 / empty / QR_INVALID (positive control resolves in own shop) | `› a customer of shop A is invisible from shop B` |
| Region scope bypass | 404 for other region and its shops | `› regional manager…` |
| Role escalation (admin→admin, owner invite, choosing a role on accept, someone else's token, expired, reuse) | refused | `› role escalation…` |
| Shop manager → organization billing / reports | refused | `› a shop manager…` |
| Billing visibility | owner + finance only | `› billing: owner and finance only…` |
| Export | own org only, aggregates only, audited, 10/h | `› export…`, `› organization roles see aggregates…` |
| Cross-tenant offline replay | refused, kept queued, nothing posted | `financial-offline.test.ts › stale shop context…` |
| Revoked device / transferred staff | refused, queue kept, new scope works | `› device moved / staff transferred…` |
| Session revocation on offboarding | old cookie → 401 | same |
| Cross-scope probing alert | `cross_scope_attempts` raised | `› organization A cannot read…` |
| Enterprise API keys | NOT IMPLEMENTED (no surface) | ENTERPRISE_API.md |

## Financial

- **Ledger isolation** — credit, payment and reversal in shop A leave shop B's ledger rows and sums identical; same person has independent balances; shop A's context cannot post to shop B's account; full reconciliation shows 0 mismatches (`financial-offline.test.ts › credit, payment and reversal…`).
- **Aggregation** — per-shop figures equal direct ledger SQL (reversal excluded); organization and regional totals equal the sum of shops; outstanding equals Σ balances; 20 concurrent credits across two shops keep every account chain gap-free (`› organization and regional totals…`). At 1 000 shops the perf run asserts outstanding = direct SQL.
- **Migration** — every id, row and total identical after 0013; accounts reconcile; existing owners keep working (`migration.test.ts`).
- **Billing isolation** — subscription and plan changes leave balances, ledger sums and row counts unchanged (`billing-staff.test.ts`).
- **Opening balances** — NOT IMPLEMENTED (DATA_MIGRATION.md; ADR-064).

## Offline

- **Device** — `sync_devices.status`; revoked on transfer, shop removal, offboarding; reactivated only by an explicit re-grant (audited).
- **Queue** — every sync and status request carries the queue's `shopId`; refusal keeps operations queued (`kind: "context"`); page reloads to the session's shop.
- **Sync** — scenario §71: devices A (shop A, owner), B (shop A, staff), C (shop B, staff) offline then reconnected twice: three ledger rows in the right shops, no duplicates, balances 17 000 / 4 000.

## Billing

- **Organization billing** — one subscription per organization; payer explicit (`payer: organization`); plan and status set by platform `billing.manage` (step-up, reason, audit).
- **Entitlements** — `entitlements.ts` only: shops, regions, staff; no subscription = one shop; `past_due` / `cancelled` / `paused` block growth, never operations. Payment collection: NOT IMPLEMENTED (Phase 10 gap).

## Analytics

Shop (`/m` dashboard, unchanged), region and organization (`orgReport`) levels; shop users have no access to organization analytics; regional managers only their region; finance read-only. All money from the ledger / balances.

## AI

The assistant runs on `MerchantContext` (session's active shop): from shop B it cannot find shop A's customer nor see its totals (`security.test.ts`). No AI code reads organization tables.

## Migration

Existing merchant → organization (owner backfill) → shop attached (unchanged) → customers, ledger, staff, sessions, subscriptions, notifications, audit preserved — proven by fingerprint equality (`migration.test.ts`).

## Performance (docs/perf/phase13-organizations.json; PGlite, laptop)

| Operation | 1 | 10 | 100 | 1 000 shops |
|---|---|---|---|---|
| Shop switcher list | 1.9 ms | 1.7 ms | 3.8 ms | 19.3 ms |
| Merchant context | 2.1 ms | 2.9 ms | 5.2 ms | 6.9 ms |
| Org scope resolution | 1.2 ms | 1.0 ms | 1.1 ms | 1.0 ms |
| Org report 30 d | 10.4 ms | 17.2 ms | 93.7 ms | 820.6 ms |
| Org report, one shop | 11.0 ms | 11.1 ms | 10.9 ms | 21.4 ms |
| Org audit | 4.2 ms | 7.6 ms | 10.0 ms | 28.7 ms |
| Scoped search | 2.6 ms | 2.5 ms | 2.7 ms | 1.9 ms |

Bottleneck: organization-wide report (linear in ledger rows; 200 k rows at 1 000 shops). Improved from 1 296 ms by an anti-join; next step daily aggregates above ~100 shops (SCALE_READINESS.md). Exports, multi-shop sync throughput at scale: not separately benchmarked (functional tests only).

## Localization

- **English / French / Arabic** — ~90 new keys per language (`org.*`, `adminBilling.*`), type-checked against English; i18n test in the full run.
- **RTL** — browser QA (isolated copy, fresh database, 360 px): organization console in Arabic RTL; user-entered shop/region/staff names isolated with `<bdi>` (fixed a truncation-direction bug found in QA).
- French — dictionary and type check only; not screenshotted this phase.

## UI / accessibility / mobile

- Browser QA at 360 px: home with shop switcher (dialog, radiogroup, current shop checked, accessible label with the full name); switching to the second shop shows its empty carnet (no leakage); organization console as owner (KPIs, regions, shops, region selector, add shop, invite); invitation accepted via `/join/:token` as a regional manager → console limited to one region and one shop; Arabic RTL.
- Single-shop merchants: no switcher, no organization item (progressive disclosure).
- NOT EXECUTED: 320 / 390 / 414 px, tablet and desktop for the new screens; automated accessibility audit (axe) — the in-app browser has no axe; semantics checked through the accessibility tree.

## Findings

**P0** — none.

**P1**
1. *(Open, pre-existing)* `scripts/migrate.ts` missing: no documented way to apply 0013 to production Postgres.
2. *(Open, pre-existing)* Phase 10 payment collection absent: plans are assigned by admins; no self-serve upgrade, no invoices.

**P2**
1. Organization report > 0.5 s above ~500 shops (measured 0.82 s at 1 000); needs daily aggregates.
2. Customer import, opening balances, API keys, outbound webhooks: not implemented (designs documented).
3. `max_active_customers` exists on plans but is not enforced.
4. Viewport sizes other than 360 px and an automated a11y audit not executed for the new screens.
5. Organization-level settings inheritance (language, notification policy) not implemented: shop rules are copied once at creation; precedence today is platform → shop → user.

**P3**
1. Organization console shows audit action codes (e.g. `org.shop_created`) rather than translated sentences.
2. Old Phase 6 lock test was timing-dependent → fixed (fixed clock).

## Required E2E scenarios (§83)

| # | Scenario | Evidence |
|---|---|---|
| 1 | Single-shop merchant unchanged | `security.test.ts › existing single-shop merchants`; `migration.test.ts` |
| 2 | Second shop | `billing-staff.test.ts › without a plan…`; browser QA |
| 3 | Switch shops | `security.test.ts › switcher…`; browser QA |
| 4 | Shop A credit invisible in B | `security.test.ts › a customer of shop A is invisible…` |
| 5 | Regional manager sees assigned shops | `security.test.ts › regional manager…`; browser QA |
| 6 | Org admin sees org-wide reports | `financial-offline.test.ts › organization and regional totals`; `security.test.ts › billing…` (admin reports) |
| 7 | Shop manager cannot access billing | `security.test.ts › a shop manager…` |
| 8 | Org admin invites staff | `security.test.ts › role escalation…`; browser QA (`/join`) |
| 9 | Staff removed, sessions handled | `financial-offline.test.ts › device moved…` (401 after offboarding); `billing-staff.test.ts › shop owner removing staff…` |
| 10 | Device changes shop | `financial-offline.test.ts › device moved / staff transferred…` |
| 11 | Offline multi-shop sync | `financial-offline.test.ts › devices A, B (shop A) and C (shop B)…` |
| 12 | Billing fails, history intact | `billing-staff.test.ts › billing failure blocks growth only…` |
| 13 | Customer at A not accessible from B | `security.test.ts › a customer of shop A is invisible…` |
| 14 | Export only authorized data | `security.test.ts › export…`, `› organization roles see aggregates…` |
| 15 | AI cross-shop retrieval denied | `security.test.ts › a customer of shop A is invisible…` (assistant part) |

## Evidence

Files: `drizzle/0013_phase13_organizations.sql`, `src/server/db/schema.ts`, `src/server/org/{scope,entitlements,shops,members,reports}.ts`, `src/server/admin/billing.ts`, `src/server/domain/{sync,shops}.ts`, `src/server/auth/{context,service}.ts`, `src/client/offline/{engine,transport,model,SyncProvider}.ts`, `src/app/api/org/**`, `src/app/api/me/{shops,active-shop}`, `src/app/api/invitations/accept`, `src/app/api/admin/{plans,merchants/[id]/subscription}`, `src/app/org/page.tsx`, `src/app/join/[token]/page.tsx`, `src/features/org/*`.

Tests: `tests/phase13/security.test.ts` (11), `financial-offline.test.ts` (5), `billing-staff.test.ts` (5), `migration.test.ts` (1), `perf.test.ts` (PERF=1, 4 scales).

### Final gate run (2026-10-05, after all changes)

```
npx tsc --noEmit   → exit 0
npx eslint .       → exit 0 (0 problems)
npx vitest run     → Test Files 43 passed | 4 skipped (47); Tests 358 passed | 13 skipped (371); 318 s
npx next build     → success (incl. /org, /join/[token], /api/org/**)
PERF=1 npx vitest run tests/phase13/perf.test.ts → 4 passed (docs/perf/phase13-organizations.json)
```

Skipped = the PERF=1-gated scale files (`tests/perf`, `tests/phase12/perf`, `tests/phase13/perf`) and one Phase 6 file skipped by design. The full run includes all Phase 3 financial, Phase 6 offline/sync, Phase 7 RBAC, Phase 8 invariants, Phase 11 growth and Phase 12 AI tests.

## GO / NO-GO (§88)

| Stop condition | Present? | Evidence |
|---|---|---|
| Cross-tenant access | No | organization/shop/region/customer IDOR tests |
| Cross-shop financial contamination | No | ledger isolation + aggregation tests |
| Role escalation | No | escalation tests |
| Scope authorization bypass | No | regional scope tests, filters, URL org ids |
| Offline replay into another shop | No | stale context + transfer tests |
| Customer privacy violation | No | cross-shop customer tests, aggregates-only org views |
| Migration changes financial totals | No | migration fingerprint equality |
| Billing alters customer balances | No | money fingerprint across status changes |
| AI bypasses scope | No | assistant cross-shop test |
| Critical data migration issue | No | migration test; re-run no-op |
| P0 security issue | No | — |
| Critical financial regression | No | full suite (below) |
