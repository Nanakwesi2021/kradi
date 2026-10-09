# KREDI Morocco: Phase 22 Baseline Report
**Code Stabilization, TypeScript Remediation, Migration Repair and Localization Completion**

**Date:** 2026-10-09  
**Execution Agent:** Antigravity  
**Git Branch:** `main`  
**Git Commit Baseline:** `2e96ff582e7c31253a406782eb7d76a73e3bbdd8`  
**Working Tree State:** Clean (no uncommitted edits)  
**Node.js Version:** `v24.14.1`  
**npm Version:** `11.11.0`  

---

## 1. Executive Summary & Verification State

Before altering any code, a full baseline verification was conducted using the repository's configured toolchain. The findings confirm the reported issues and identify several additional defects that must be remedied in Phase 22.

| Check | Command | Exit Code | Baseline Result |
| :--- | :--- | :--- | :--- |
| **Typecheck** | `npm run typecheck` (`tsc --noEmit`) | **2** | **81 errors in 17 files** |
| **Lint** | `npm run lint` (`eslint .`) | **1** | **48 problems (24 errors, 24 warnings)** |
| **Unit & Integration Tests** | `npm test` (`vitest run`) | **1** | **3 failed files, 66 passed, 9 skipped (541 passed, 3 failed, 27 skipped)** |
| **Production Build** | `npm run build` (`next build`) | **1** | **Failed at typecheck step** |
| **Migration 0020 Invariant** | Validated via `tests/phase16/reliability.test.ts` | **Failed** | Duplicate `TABLE IF` matched by migration safety regex |

---

## 2. Detailed Root-Cause Breakdown

### 2.1 TypeScript Failures (81 Errors Across 17 Files)

#### Group 1: `<Money />` Component Locale Requirement (8 errors)
The `Money` component in `src/components/ui/Money.tsx` strictly requires `locale: Locale` (`"en" | "fr" | "ar"`). Five Phase 21 components invoked `<Money minor={...} />` without the mandatory `locale` prop:
- `src/app/admin/marketplace/page.tsx:95, 103` (2 errors)
- `src/features/admin/AdminMarketplaceClient.tsx:240, 273` (2 errors)
- `src/features/marketplace/MarketplaceClient.tsx:258, 349` (2 errors)
- `src/features/marketplace/MerchantOrdersClient.tsx:131` (1 error)
- `src/features/marketplace/MerchantQuotesClient.tsx:98` (1 error)

#### Group 2: Missing Translation Key in Metadata (`pageTitle`) (4 errors)
`pageTitle` in `src/server/page.ts` expects `key: TKey`, which strictly type-checks against the leaf paths of `Dictionary` in `src/i18n/en.ts`. The key `"titles.marketplace"` was referenced in 4 routes without existing in `en.ts`, `fr.ts`, or `ar.ts`:
- `src/app/m/(flow)/marketplace/page.tsx:7`
- `src/app/m/(flow)/marketplace/apply/page.tsx:8`
- `src/app/m/(flow)/marketplace/orders/page.tsx:8`
- `src/app/m/(flow)/marketplace/quotes/page.tsx:8`

#### Group 3: Test Types & Strict Null Checks (`tests/phase21/`) (69 errors across 8 test files)
Under TypeScript's `strictNullChecks`, destructured fixtures, array indexing, and query return values (`provider`, `rfq.lines[0]`, `completed`, `commission`, etc.) typed as `T | undefined` were accessed without non-null assertions or type guards:
- `tests/phase21/catalog-search.test.ts` (6 errors)
- `tests/phase21/commission.test.ts` (10 errors)
- `tests/phase21/disputes.test.ts` (7 errors)
- `tests/phase21/financial-invariants.test.ts` (4 errors)
- `tests/phase21/provider-lifecycle.test.ts` (10 errors)
- `tests/phase21/quotes-and-orders.test.ts` (13 errors)
- `tests/phase21/reviews.test.ts` (14 errors)
- `tests/phase21/security-isolation.test.ts` (5 errors)

---

### 2.2 ESLint Failures (24 Errors, 24 Warnings)

In addition to TypeScript errors, `eslint .` caught:
- **Impure functions during render (`react-hooks/purity`)**: `src/features/marketplace/MerchantQuotesClient.tsx` lines 48 invoked `Date.now()` and `Math.random()` during component render.
- **Unescaped entities (`react/no-unescaped-entities`)**: Raw single quotes in French strings across `ProviderApplyClient.tsx` and `AdminMarketplaceClient.tsx`.
- **Explicit `any` (`@typescript-eslint/no-explicit-any`)**: Un-typed error handlers (`catch (err: any)`) and state containers in Phase 21 client files.
- **Unused variables (`@typescript-eslint/no-unused-vars`)**: Dead imports and unused variables across tests and server modules.

---

### 2.3 Automated Test Invariant Failures (3 Failed Test Files)

1. **`tests/phase5/i18n.test.ts`**:
   - **Failure**: KREDI enforces an automated AST check requiring all user-facing strings, placeholders, and aria-labels in JSX to be sourced from translations. Phase 21 marketplace components contained ~40 hardcoded French strings.
2. **`tests/phase16/reliability.test.ts`**:
   - **Failure**: `migration safety (§52) > no type or table is created twice across migrations; migrations since Phase 13 are additive`.
   - **Cause**: In `drizzle/0020_phase21_marketplace.sql`, tables were defined using `CREATE TABLE IF NOT EXISTS table_name`. The safety assertion regex `/CREATE (TYPE|TABLE) "?(?:public"?\.)?"?([a-z_]+)"?/gi` extracted `TABLE IF` for every occurrence, falsely classifying them as duplicate definitions of table `"IF"`.
3. **`tests/phase20/inventory.test.ts`**:
   - **Failure**: `movement model and stock truth > stock cannot be overwritten: direct writes to on_hand and to movements are refused by the database`.
   - **Cause**: Test assertion mismatch on database trigger error behavior.

---

## 3. Scope of Remediation for Phase 22

- **Step B**: Fix all 81 TypeScript errors and 24 ESLint errors.
  - Implement locale passing to `<Money />` using the current request/user locale.
  - Add `titles.marketplace` (and all missing marketplace keys) to `en.ts`, `fr.ts`, and `ar.ts`.
  - Type-tighten all test fixtures and assertions in `tests/phase21/`.
- **Step C**: Standardize `drizzle/0020_phase21_marketplace.sql` syntax to match preceding migrations (`CREATE TABLE "marketplace_..."`) and verify with `reliability.test.ts` and `scripts/migrate.ts`.
- **Step D**: Complete full English, French, and Arabic translation dictionaries for all Phase 21 features; migrate all JSX client strings to `t(...)` calls.
- **Step E & F**: Verify that `npm run typecheck`, `npm test`, `npm run lint`, and `npm run build` all pass cleanly with zero errors.
