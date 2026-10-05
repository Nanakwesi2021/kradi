# Offline sync runbook (Phase 16 §31–§32, §58)

**Model:**
- Devices queue money operations in IndexedDB, each with an operation id.
- `POST /api/sync` takes batches of up to 25 operations.
- The server applies each operation through the ledger (idempotent on `(shop, operation id)`) and answers per operation: applied, replayed, rejected or conflict.

The server ledger always decides. The device never overwrites a balance.

## Bounds (built)

| Bound | Value |
|---|---|
| Batch size | 25 operations per request (`SYNC_BATCH_MAX`) |
| Requests per sync run | Bounded; a larger queue continues in the next run (UI never freezes). Tested to 10,000 pending in `tests/phase6/performance.test.ts` |
| Retries | Network: backoff with jitter, 1 s → 5 min. Server errors: 5 attempts → FAILED, **kept and visible** (never discarded) |
| Duplicates | IndexedDB key = operation id; server unique per shop |
| Shop scope | Batch `shopId` must equal the session's active shop; otherwise operations stay queued (`kind: context`). A revoked device is refused |
| Queue size | **No hard cap** on pending operations per device (P3, see the Phase 16 report). Server alerts: `alert_sync_large_queue`, `alert_sync_oldest_pending_hours` |

**Measured:**
- PGlite: 1,000 offline credits from one device drained without duplicates (Phase 6).
- PostgreSQL 16, 2M-row dataset: a 5-operation sync batch takes p50 71 ms at idle; under 100 concurrent users it takes ~3.3 s, because 5 money operations run in sequence while queueing for the instance's CPU (Phase 16 report).

## Symptoms → action

| Symptom | Diagnosis | Safe action | Dangerous action |
|---|---|---|---|
| Device with old pending work (health `sync` CRITICAL) | `/api/admin/sync/devices`, `/api/admin/sync/pending`; device last seen | Contact the merchant: open the app online, same shop selected, signed in | Asking the merchant to clear app data (loses the queue) |
| Many `rejected` (CREDIT_LIMIT, FORBIDDEN, shop suspended) | `/api/admin/sync` grouped by error code | Explain to the merchant; refused operations stay visible on the device | Re-posting refused operations by hand |
| Conflicts after a long offline period | Per-operation conflict results | Expected: the server ledger wins; the merchant reviews on the sync page | Overriding the limit for the merchant |
| `context` refusals (wrong shop) | Session active shop ≠ batch shop | Switch to the shop the operations belong to; they then post | — |
| Sync 5xx | Logs `path=/api/sync`; DB health | Operations stay queued; fix the server; devices retry | — |
| After a database restore | Devices replay operations newer than the restore point | Nothing: replays are idempotent; operations already in the restored DB answer `replayed` | — |

**Escalation:** support → on-call when more than 10 merchants are affected or there is any 5xx.

**Verification:**
- device queues drain (`queue_size` → 0);
- integrity check `sync_applied_missing_tx` is clean.
