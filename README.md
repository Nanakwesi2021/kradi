# KREDI Morocco

Digital neighbourhood credit ledger ("carnet") for Moroccan hanouts. Next.js 16 (App Router) + TypeScript strict + Drizzle ORM on PostgreSQL.

- Product baseline: [KREDI_Morocco_Claude_Master_Spec.md](KREDI_Morocco_Claude_Master_Spec.md)
- Approved UX (Phase 1): [docs/design/KREDI_Phase1_UX_Spec.md](docs/design/KREDI_Phase1_UX_Spec.md), tokens in [docs/design/tokens.json](docs/design/tokens.json)
- Phase 2 implementation report: [docs/PHASE2_REPORT.md](docs/PHASE2_REPORT.md)
- Phase 4 report (merchant operations, includes the Phase 3 audit): [docs/PHASE4_REPORT.md](docs/PHASE4_REPORT.md)
- Metric definitions: [docs/financial-metrics.md](docs/financial-metrics.md) (money figures), [docs/product-metrics.md](docs/product-metrics.md) (product analytics), [docs/reporting.md](docs/reporting.md) (platform reporting engine)
- Phase 6 report (offline-first sync, includes the Phase 1–5 audit): [docs/PHASE6_REPORT.md](docs/PHASE6_REPORT.md)
- Phase 7 report (platform administration & governance): [docs/PHASE7_REPORT.md](docs/PHASE7_REPORT.md)
- Architecture (incl. offline sync & admin): [docs/architecture.md](docs/architecture.md) · roadmap: [docs/roadmap.md](docs/roadmap.md)
- Architecture decisions: [docs/decisions.md](docs/decisions.md)

## Run locally

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:3000. Without `DATABASE_URL` the app uses an embedded PGlite Postgres in `./.data/pglite` (development only) and applies migrations on start.

**Signing in during development:** no SMS provider is integrated yet. With `SMS_PROVIDER=dev-outbox` (default), OTP codes are written to the database and listed at http://localhost:3000/dev/outbox. That page returns 404 in production.

**Platform Administration:** Accessible at http://localhost:3000/admin. Granting platform admin rights during local development requires adding an entry in `platform_admins`:
```sql
INSERT INTO platform_admins (user_id, role, reason)
SELECT id, 'platform_owner', 'bootstrap'
FROM users WHERE phone = '+212661234567';
```

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm run build` | Production build (type-checks) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint (Next core-web-vitals + TypeScript + `no-console`) |
| `npm test` | Vitest: unit, integration, financial, security, Phase 4–7 scenario, chaos and offline tests on an in-memory Postgres (PGlite) and an in-memory IndexedDB |
| `PERF=1 npx vitest run tests/perf/scale.test.ts` | Phase 4 scale run: 100/1k/10k customers with 1k/10k/100k transactions; writes `docs/perf/phase4-scale.json` |
| `PERF=1 npx vitest run tests/perf/admin-scale.test.ts` | Phase 7 admin scale run: 1k/10k/100k merchants and up to 1M transactions; writes `docs/perf/phase7-scale.json` |
| `npm run db:generate` | Generate a SQL migration from `src/server/db/schema.ts` |

## Configuration

See [.env.example](.env.example). Production requires `DATABASE_URL` (PostgreSQL) and `KREDI_SECRET` (32+ chars). Migrations in `drizzle/` must be reviewed and applied explicitly in staging/production; they are only auto-applied for the embedded development database.

**Customer messages.** Money operations write domain events; after each response the server turns them into SMS (`src/server/domain/notifications.ts`). In production also call `POST /api/internal/notifications` every minute with `Authorization: Bearer $KREDI_CRON_SECRET` so retries and restarts are covered. Until an SMS provider is integrated, messages are recorded as "skipped (provider unavailable)" and the merchant sees that, never "sent". "Delivered" is only set from a signed provider receipt (`/api/webhooks/sms`).

**Offline.** Merchants can record credits, cash payments, cash sales and new customers without network; they are saved in IndexedDB and sent by the sync engine (`src/client/offline`) to `POST /api/sync`, where the server re-checks everything and posts through the ledger. See [docs/architecture.md](docs/architecture.md#offline-sync-phase-6). The service worker is registered in production builds only; to try it in development run `localStorage.setItem("kredi_sw", "1")` in the browser console and reload (remove it afterwards: in development it can serve stale build assets).

## Layout

```
src/app            routes (pages + /api route handlers)
src/components/ui  design-system components (Carnet system)
src/features       feature modules (sale, customers, offline, portal, owner, auth)
src/client         browser-only: API client, offline: model, engine, IndexedDB, network state, provider, service worker registration
src/server         auth, domain services, db schema/client, API wrapper
src/integrations   provider boundaries (SMS, payments)
src/i18n           en/fr/ar dictionaries, typed keys, locale registry, RTL
src/lib            money, phone, dates, validation, error codes (shared)
tests              unit + integration (tenant isolation, roles, idempotency, immutability)
drizzle            SQL migrations (incl. ledger/audit immutability triggers)
public/sw.js       service worker (hashed assets + offline fallback only)
```
