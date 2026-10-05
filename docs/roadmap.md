# Roadmap

What is done is in [CHANGELOG.md](../CHANGELOG.md); how it works is in [architecture.md](architecture.md). This page lists what comes next, in order, based on the repository as it stands after Phase 6.

## Done

| Phase | Scope |
|---|---|
| 1 | UX/UI design and research |
| 2 | Architecture, auth, authorization, database, components, localisation |
| 3 | Ledger integrity: append-only, idempotent, audited, no negative balance |
| 4 | Merchant operations, customers, transactions, QR, receipts, notifications |
| 5 | Payment architecture (sandbox only), notification service, receipts, English/French/Arabic |
| 6 | Offline-first sync engine, conflicts, device identity, service worker, observability |
| 7 | Platform administration console, 7 RBAC roles, step-up auth, two-person corrections, reporting & exports, health monitoring |

## Next: Pilot & Production Deployment (Phase 8)

Reliability before features. Everything in this list blocks a pilot with real shops.

1. **Real PostgreSQL**: run the full suite and the chaos tests against PostgreSQL 16 (concurrency, row locks, unique races), and load-test `/api/sync` with several devices.
2. **Real devices**: offline QA on low-end Android (Chrome) and iPhone (Safari, home-screen app) on 3G. Check service-worker install and update, IndexedDB eviction under storage pressure, and the 72 h offline window.
3. **Hosting and operations**: staging environment, managed Postgres, backups and restore drill, migrations pipeline, error tracking, alert delivery (the alert rules exist; nothing pages anyone yet), scheduler for `/api/internal/notifications`.
4. **Providers**: contract and integrate one SMS provider. Pick a payment provider after verifying the items marked UNVERIFIED (Phase 5 research); the sandbox stays dev-only.
5. **Pilot merchant onboarding**: structured onboarding, initial carnet import assistance, physical shop collateral (QR stands), and pilot feedback tracking.

## Later (not before the offline financial workflow is proven in the field)

Multi-shop switcher · push notifications · PDF statements · WhatsApp channel. Merchant financing, credit scoring, supplier marketplace, inventory, loyalty, advertising, cross-merchant debt and consumer lending are explicitly out of scope until then.
