# Handoff (2026-10-05, after Phase 13)

State: version 0.13.0. All gates green at handoff: `npx tsc --noEmit`, `npx eslint .`, `npx vitest run` (358 passed, 13 skipped = PERF-gated), `npx next build`.

## Start

```bash
npm install
npm run dev            # http://localhost:3000 (embedded PGlite in .data/pglite, migrations auto-applied on start)
```

Only one `next dev` per folder: stop any other dev server first. A dev server started before a new migration must be restarted to apply it.

## Becoming an admin locally

With the dev server stopped (PGlite is single-process), or through any Postgres client in production:

```sql
INSERT INTO platform_admins (user_id, role, reason) SELECT id, 'platform_owner', 'bootstrap' FROM users WHERE phone = '+212…';
```

Login codes in development: `/dev/outbox`.

## Where things are

| Phase | Report | Code |
|---|---|---|
| 12 Intelligence / AI | docs/PHASE_12_INTELLIGENCE_READINESS_REPORT.md | src/server/intelligence/ |
| 13 Organizations / multi-shop | docs/PHASE_13_SCALE_READINESS_REPORT.md | src/server/org/, src/app/org, src/app/api/org |
| Architecture / decisions | docs/architecture.md, docs/decisions.md (ADR-053…064) | |

## Open items (from the Phase 13 report)

1. `scripts/migrate.ts` (reviewed migration runner for Postgres) does not exist.
2. Subscription payment collection (Phase 10) not built; plans are assigned by a finance admin (`PUT /api/admin/merchants/:id/subscription`).
3. Not built, designs documented: customer import, opening balances, API keys, outbound webhooks.
4. Organization report > 0.5 s above ~500 shops: add daily per-shop aggregates.
5. Not yet checked: new screens at 320/390/414 px, tablet, desktop; automated a11y audit; French screenshots; native review of FR/AR strings.
