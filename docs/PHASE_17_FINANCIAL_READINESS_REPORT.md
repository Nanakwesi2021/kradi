# Phase 17: financial infrastructure readiness report

**Date:** 2026-10-06 · **Version:** 0.17.0

**Evidence labels:**
- **VERIFIED:** by a passing automated test.
- **MEASURED:** by a recorded run.
- **MODELED:** a reasoned estimate with no run behind it.
- **UNVERIFIED:** claimed but not checked.
- **NOT_TESTED:** no test exists.
- **REQUIRES_LEGAL_REVIEW:** needs counsel before anything is decided.
- **ARCHITECTURALLY_READY_NOT_ACTIVATED:** built and tested, but switched off.
- **EVIDENCE_MISSING:** a claim that cannot be supported.

## Decision

| Question | Answer |
|---|---|
| Is the code-level financial integrity of KREDI fit for real merchants' records (Domain A) and sandbox payments (Domain C)? | **GO.** All Phase 17 integrity criteria are VERIFIED or MEASURED (below) |
| May settlement, reconciliation and the clearing journal run on **real money**? | **NO-GO.** No real provider, no provider contract, no legal opinion, no staffed finance operations, no alert routing. ARCHITECTURALLY_READY_NOT_ACTIVATED behind `finance_infrastructure` (off) |
| May KREDI charge merchants (platform billing)? | **NO-GO.** Invoices and collection are not built (audit F10); tax treatment is REQUIRES_LEGAL_REVIEW |
| May KREDI hold funds, pay out, lend, or score customers? | **Out of scope.** Regulated. Not built by decision (FINANCIAL_REGULATORY_BOUNDARIES.md) |

The Phase 16 operational NO-GO (no production environment, monitoring, on-call, scheduler or SMS provider) still stands and is not repeated here.

## What changed

**1. Five P1 defects in existing money flows were fixed** (audit F1–F5, PHASE_17_FINANCIAL_ARCHITECTURE_AUDIT.md):

| # | Defect | Fix |
|---|---|---|
| F1 | Failed refunds were **deleted** | Kept as `failed`, with a refund state machine, a no-delete trigger, and one *live* refund per payment |
| F2 | A refund the provider answered "pending" was never completed | The job drives it again with the same provider key |
| F3 | A crash between the provider refund and the ledger reversal was never recovered | Same as F2; the reversal is keyed by the refund id |
| F4 | A crash between payment verification and ledger posting left the payment unposted forever | `recoverUnpostedPayments` |
| F5 | An admin correction was marked executed **before** its reversal existed | New `executing` state plus recovery |

**2. New Domain C/D infrastructure.** All of it is flag-gated and sandbox-only:
- central idempotency;
- versioned immutable fee schedules;
- a double-entry clearing journal with DB-enforced balance, immutability and period locks;
- provider statement import and deterministic reconciliation (13 exception types, never auto-fixed, never deleted);
- settlement batches and items from provider reports;
- four-eyes waivers and adjustments;
- financial periods;
- a money trace;
- reports by domain.

**3. Seven new integrity checks and five new risk signals.**

**4. An admin finance screen** (`/admin/finance`) with four finance permissions; approval and configuration require step-up.

**5. Found and fixed while writing this report** (session of 2026-10-06):
- **The finance Approve/Reject buttons could never succeed.** The screen sends `confirm: true`, and the strict API schema refused it. Four-eyes decisions were therefore impossible from the UI. Fixed; VERIFIED by a test that sends exactly what the screen sends.
- **A settlement-adjustment approval could stay in `executing` forever** if posting failed (closing period) or the process died. It now fails visibly, or is recovered by the finance job. VERIFIED.
- **The screen had no way to request an adjustment or close a period;** these were API-only. Both were added, translated (fr/ar/en) and VERIFIED through the API.
- **`SettlementRecorded` was declared but never emitted.** It is now emitted per shop at import, inside the outbox transaction. Its emission is NOT_TESTED by a dedicated assertion.

## Evidence

### Automated tests

| TEST | ENVIRONMENT | COMMAND | EXPECTED | ACTUAL |
|---|---|---|---|---|
| Money, fees (10,000-case property), state machines, idempotency (30 concurrent), journal (300-entry property), period close | PGlite (in-memory PG 16), Node 24 | `npx vitest run tests/phase17/finance.test.ts` | all pass | **13/13 pass**. VERIFIED |
| Financial drill: end-to-end chain, duplicate/forged webhooks, crash recovery (payment, refund, correction, adjustment), provider outage, DB failure rollback, offline replay, 9 exception scenarios, exception lifecycle, four-eyes adjustment, screen requests through the API | PGlite | `npx vitest run tests/phase17/drill.test.ts` | all pass | **15/15 pass**. VERIFIED |
| Security: role matrix, step-up, state bypass, flag gate, cross-merchant refund (IDOR), DB refuses balance/ledger edits, no balance-writing route, AI has no money tool | PGlite | `npx vitest run tests/phase17/security.test.ts` | all pass | **7/7 pass**. VERIFIED |
| Migration 0016 on pre-Phase-17 data | PGlite | `npx vitest run tests/phase17/migration.test.ts` | identical fingerprint | **1/1 pass**: applied in 208–301 ms, fingerprint identical, refunds renamed. VERIFIED |
| Full regression (all phases) | PGlite | `npx vitest run` | all pass | See §Final gates below |

### PostgreSQL load (MEASURED, `docs/perf/phase17-finance.json`)

**Environment:**
- PostgreSQL 16.15 (Homebrew, x86_64), Node v24.14.1, pool 20;
- sandbox provider in-database (no network latency), one laptop.
- **Command:** `PG_LOAD=1 DATABASE_URL=… npx vitest run tests/phase17/pg.finance.test.ts`. Result: 3/3 pass.

| Scenario | EXPECTED | ACTUAL |
|---|---|---|
| 2,000 online payments end to end, 50 in parallel | each succeeds once, one ledger row each | 2,000 succeeded, 2,000 posted, 2,000 ledger rows; 48.8 s wall, **41 payments/s** |
| Latency: initiate | — | p50 546 ms, p95 738 ms, p99 832 ms, max 1,079 ms |
| Latency: webhook verify + post | — | p50 564 ms, p95 783 ms, p99 974 ms, max 1,148 ms |
| 100 × the same webhook event | 1 effect | 1 accepted, 99 duplicate, **1 ledger row** |
| 20 concurrent refunds of one payment | 1 refund | 20 requests answered, **1 refund row, 1 completed, 1 reversal**, provider refunded 7,777 once, payment `refunded` |
| Clearing journal for 2,001 payments + 1 refund | one entry each | 2,002 entries in 9.7 s |
| Statement reconciliation | all match | 2,002 KREDI = 2,002 provider = 2,002 matched, **0 exceptions, difference 0**, 3.0 s |
| Settlement import | consistent | 1 report, 2,002 items, gross 5,510,930, fees 338,093, net 5,172,837 (minor units); `settled`, `matched`; 17.7 s |
| Trial balance after everything | balanced, receivable 0 | debits = credits = 11,037,414 across 160 accounts; **open provider receivable 0**; 16 ms |
| Integrity monitor (16 checks) | 0 findings | **0 new findings**, 102 ms |

**What these numbers are not:**
- The latency is dominated by 50 parallel clients on a 20-connection pool on a laptop, so it is not a production SLO.
- It has no provider network latency (the sandbox is in-database).
- Settlement import at 17.7 s for 2,002 items runs one fee lookup per item. That is acceptable for a daily batch; a batched lookup is a Phase 18 optimisation (P3).

### Final gates (2026-10-06)

| Gate | Command | Result |
|---|---|---|
| Types | `npx tsc --noEmit` | 0 errors |
| Lint | `npx eslint .` | 0 problems in `src` and `tests`. 2 errors in the untracked `scratch/promote.mjs` (not part of the codebase; see Open items) |
| Tests | `npx vitest run` | 56 files: **424 passed, 25 skipped** (PostgreSQL-gated load tests), **1 failed**: `phase6/network-sw` "versions agree", because the version was bumped to 0.17.0 while the run was in progress. Re-run alone: **8/8 pass**. The two adjustment tests changed after the full run were re-run alone and pass |
| Build | `npx next build` | Success |
| Bundle budget | `node scripts/check-bundle.mjs` | 344 KB gzip JS total (budget 380); largest chunk 70 KB (budget 75) |

### Not tested / missing

| Item | Label |
|---|---|
| A real provider's statement and settlement formats | NOT_TESTED (no provider) |
| Settlement and reconciliation at production volume (e.g. 100k payments/day) | MODELED only: linear in payments, so roughly 50× the measured times |
| Migration 0016 on a production-sized database | NOT_TESTED |
| `SettlementRecorded` emission count | NOT_TESTED (dedicated assertion missing) |
| `/admin/finance` page rendering in a browser after today's additions | NOT_TESTED this session (type-checked and built only) |
| Provider balance reconciliation | Not built (no balance API): TREASURY_ARCHITECTURE.md |
| Tax on fees, VAT on platform billing | REQUIRES_LEGAL_REVIEW |
| Whether the provider-collects model keeps KREDI outside payment-institution rules | REQUIRES_LEGAL_REVIEW |
| Platform billing invoices and collection | Not built (F10) |

## Phase 17 criteria

| Criterion | State | Evidence |
|---|---|---|
| Four domains separated: no shared table, balance or report total | VERIFIED by design and review | FINANCIAL_SOURCE_OF_TRUTH.md; reports name their domain |
| No direct modification of posted transactions or balances | VERIFIED | DB triggers; `security.test.ts` |
| Integer minor units, MAD, bounds | VERIFIED | `finance.test.ts` |
| Explicit state machines; illegal moves refused | VERIFIED | `finance.test.ts`, `security.test.ts` |
| Central idempotency; one effect under concurrency | VERIFIED + MEASURED | 30 concurrent (PGlite); 100 webhooks, 20 refunds (PG) |
| Atomicity; crash recovery for every external gap | VERIFIED | drill: payment, refund, correction, adjustment |
| Outbox events | VERIFIED (pre-existing); extended | FINANCIAL_EVENT_ARCHITECTURE.md |
| Deterministic reconciliation; exceptions never deleted or silently fixed | VERIFIED | drill: KREDI rows byte-identical before and after; delete refused |
| Settlement `gross − fees + adjustments = net` | VERIFIED | DB CHECK + import check + drill |
| Versioned fees; history never repriced | VERIFIED | `finance.test.ts` |
| Double-entry where justified (clearing journal) | VERIFIED + MEASURED | property test; PG trial balance |
| Financial periods | VERIFIED | period close test, API test |
| Four-eyes, limits, risk signals | VERIFIED | drill; FINANCIAL_RISK_ENGINE.md |
| Correlation / money trace | VERIFIED | drill trace assertion |
| Admin screens, no god mode, AI boundary | VERIFIED | `security.test.ts` |
| Feature flag and sandbox only | VERIFIED | flag gate test |
| Migration safety | VERIFIED (PGlite fixture), NOT_TESTED at volume | FINANCIAL_MIGRATION_RUNBOOK.md |
| Regulated functionality not activated | VERIFIED | No payout, wallet, fund-holding or billing-collection code exists |

## Open items

| P | Item | Owner |
|---|---|---|
| **P1** | Legal opinion on the provider-collects model, KREDI fees and billing (REQUIRES_LEGAL_REVIEW) | Founder + counsel |
| **P1** | Real payment provider: contract, adapter (`getPayment`, `refund`, `getRefund`, `listTransactions`, `listSettlements`), contract tests | Engineering, after legal |
| **P1** | Platform billing (invoices, collection, VAT) before charging any merchant (F10) | Product + engineering, after legal |
| P1 (carried) | Phase 16 operational P1s: environment, monitoring, alert routing (including the finance alerts added to ALERTING_POLICY.md), on-call, scheduler, SMS | Platform owner |
| P2 | Two trained finance admins (four-eyes needs two people) | Operations |
| P2 | Rolling-deploy hazard for 0016: refunds must be paused during the deploy (FINANCIAL_MIGRATION_RUNBOOK.md) | Release owner |
| P2 | Provider balance reconciliation once a balance API exists | Engineering |
| P3 | Batched fee lookup in settlement import (17.7 s for 2,002 items) | Engineering |
| P3 | Test for `SettlementRecorded`; browser check of the new finance controls | Engineering |
| P3 | Drop the unused legacy `idempotency_keys` table (contract release) | Engineering |
| P3 | Remove or ignore `scratch/promote.mjs`: an untracked local script that promotes the first user to platform owner. It fails lint and must never be committed | Whoever created it |

## Phase 18 (proposed)

1. **Legal and provider selection** (blocking): written opinion, provider contract, report formats.
2. **Real provider adapter** behind the same contract, with a recorded-fixture contract test and a shadow period: reconciliation runs, nothing is shown to merchants, exceptions are reviewed daily for 30 days.
3. **Platform billing (Domain B):** invoices with legal numbering, a billing provider, dunning, and revenue recognition in the journal (`platform_revenue`), once tax is settled.
4. **Operational launch of finance:** alert routing live, two finance admins trained on the runbooks, then flag on for one provider with daily sign-off.
5. **Performance:** batched settlement import, and reconciliation partitioned by day for volume.

## Documents

Architecture and policy:
- PHASE_17_FINANCIAL_ARCHITECTURE_AUDIT.md
- FINANCIAL_SOURCE_OF_TRUTH.md
- RECONCILIATION_ENGINE.md
- SETTLEMENT_ARCHITECTURE.md
- TREASURY_ARCHITECTURE.md
- FINANCIAL_RISK_ENGINE.md
- FINANCIAL_EVENT_ARCHITECTURE.md
- FINANCIAL_REGULATORY_BOUNDARIES.md
- FINANCIAL_INTEGRITY.md

Runbooks:
- FINANCIAL_OPERATIONS_RUNBOOK.md
- RECONCILIATION_RUNBOOK.md
- SETTLEMENT_RUNBOOK.md
- FINANCIAL_MIGRATION_RUNBOOK.md

Updated: ALERTING_POLICY.md (finance alerts).
