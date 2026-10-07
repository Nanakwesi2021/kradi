# Phase 19: network readiness report

**Date:** 2026-10-06 · **Version:** shipped in 0.20.0 together with Phase 20 (Phase 19 was never released on its own).

**Evidence labels:** VERIFIED (passing automated test) · MEASURED (recorded run) · MODELED · UNVERIFIED (code reading only) · NOT_TESTED · plus the phase labels EVIDENCE_MISSING, PARTIALLY_IMPLEMENTED, REQUIRES_LEGAL_REVIEW, ARCHITECTURALLY_READY_NOT_ACTIVATED.

## Executive summary

**Decision: GO for the code, with every network feature OFF (ARCHITECTURALLY_READY_NOT_ACTIVATED). NO-GO for activation** until the legal review (consent texts, CNDP declaration, partner data agreements) and an external penetration test of the partner API. **No financial reward is active**, and none can be until billing collection exists.

KREDI did not become a marketplace. A customer known at Shop A is invisible to Shop B unless that customer confirms a connection; scanning a QR grants nothing; partners can only read, one shop at a time; admins see counts, never who is connected to whom. Network code writes no financial table (static test), and with the flags off, credit, payments and the customer portal behave exactly as before (VERIFIED).

## What was built

| Area | Status | Evidence |
|---|---|---|
| Audit (findings N1–N12) | Done | PHASE_19_NETWORK_READINESS_AUDIT.md |
| Consented connections (QR / link, single-use 10 min or poster 30 d / 200 uses) | BUILT, flag off | VERIFIED |
| Consent model (purpose, categories, version, revocation, immutable history) | BUILT | VERIFIED |
| Revocation stops that shop's messages at send time; account and ledger untouched | BUILT | VERIFIED |
| Opt-in public profile and rate-limited directory | BUILT, flag off | VERIFIED |
| Partner lifecycle, 9-item security review, sandbox, read-only scopes, 1 h tokens, ids-only webhooks | BUILT, flag off | VERIFIED |
| Customer and merchant self-export | BUILT | VERIFIED |
| Access log (immutable) | BUILT | VERIFIED |
| Abuse signals (invitation spam, connect probing, referral farming, partner scope denials) | BUILT | VERIFIED |
| Network analytics with small-cell suppression | BUILT | VERIFIED |
| Network economics / rewards | NOT ACTIVATED by decision | NETWORK_ECONOMICS.md |

## Evidence

| TEST | ENVIRONMENT | COMMAND | EXPECTED | ACTUAL | RESULT |
|---|---|---|---|---|---|
| Network security, privacy, partner, referral, isolation | PGlite, Node 24 | `npx vitest run tests/phase19/network.test.ts` | all pass | **22/22** | VERIFIED |
| 0017 + 0018 on existing data | PGlite | `npx vitest run tests/phase19/migration.test.ts` | identity, accounts, ledger identical; no network row created | identical; applied in 201–469 ms | VERIFIED |
| Performance | PGlite, laptop | `PERF=1 npx vitest run tests/phase19/perf.test.ts` | measured | directory search over 1 000 profiles p50 22.5 / p95 37.8 ms; connection accept p50 49.5 / p95 70.3 ms; partner customer read p50 18.2 / p95 39.5 ms; ledger credit alone p50 26.1 / p95 40.1 ms vs interleaved p50 24.6 / p95 37.2 ms | MEASURED (not a capacity claim; PGlite is single-threaded, so this shows no added cost per call, not contention) |
| Full regression | PGlite | `npx vitest run` | all pass | see PHASE_20 report (same run) | see there |

## Security and privacy

See NETWORK_SECURITY_AUDIT.md (S1–S23) and NETWORK_PRIVACY_MODEL.md. No P0 or P1 open. Not tested: third-party penetration test (S23), brute force at scale on the token endpoint (S22).

## Findings

| Severity | Finding | Status |
|---|---|---|
| P0 | none | — |
| P1 | none | — |
| P2 | N1–N8 (no consented connection, no consent model, no per-shop revocation, dead partner tables, full partner webhook payloads, no directory, no self-export, no access log) | Fixed in this phase |
| P3 | N9–N10 (referral device/subnet unused; no abuse signals) | Fixed |
| P3 | N11 global preferred locale; N12 global SMS opt-out visible indirectly | Accepted, documented |

## Remaining risks and unverified areas

- REQUIRES_LEGAL_REVIEW: consent texts (EN/FR/AR), the rule that revoking consent does not erase a debt record, directory and partner processing (CNDP), partner contracts and retention.
- External penetration test of `/api/partner/*`: NOT_TESTED.
- Partner deletion on their side: contractual, not technically enforceable.
- Native-speaker review of the French and Darija strings.

## GO / NO-GO

- **GO**: merge and deploy with `network_connections`, `network_directory`, `partner_platform` OFF.
- **NO-GO**: turning any of them on before the legal review; `partner_platform` before a penetration test; any reward before billing collection.
