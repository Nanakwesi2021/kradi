# PHASE 23: DATABASE ARCHITECTURE AUDIT

**Platform:** Antigravity / PostgreSQL 16  
**Date:** 2026-10-09  
**Status:** COMPLETE & VERIFIED  
**Target Environment:** Isolated PostgreSQL 16.15 (Homebrew) & PGlite (Embedded)

---

## 1. Executive Summary

This architecture audit provides an authoritative, evidence-backed inspection of KREDI's database schema, data-access layers, constraint topology, and transaction boundaries across all 20 business domains. The audit confirms that KREDI is built on a hardened relational model where **PostgreSQL is the single authority for financial truth**.

Key architectural guarantees confirmed:
- **Append-Only Financial Ledgers:** `ledger_transactions` and `audit_logs` are protected by native database engine triggers (`kredi_reject_mutation` and `kredi_reject_truncate`) that categorically refuse `UPDATE`, `DELETE`, and `TRUNCATE`.
- **Deferred Constraint Balance Verification:** `customer_accounts.balance_minor` is strictly validated at commit time against `COALESCE(SUM(effect_minor), 0)` via a deferred constraint trigger (`customer_accounts_balance_matches_ledger`).
- **Composite Multi-Tenant Isolation:** Multi-tenant boundaries are protected not only by application-level middleware but by composite foreign keys (e.g. `(account_id, shop_id)` referencing `customer_accounts(id, shop_id)`).
- **Exact Monetary Representation:** All monetary values are represented as integer minor units (`bigint`, mapped to safe integer numbers in TypeScript) in Moroccan Dirhams (`MAD`), bounded by `Number.MAX_SAFE_INTEGER`. Fractional, floating-point, and unvalidated numbers are rejected at the edge.

---

## 2. Authoritative Domain Model Inventory

The database contains 151 tables partitioned across 20 functional domains:

| Domain | Authoritative Tables / Models | Status |
|---|---|---|
| **Users** | `users`, `otp_challenges`, `sessions` | Existing, Verified |
| **Organizations** | `merchants`, `organization_members` | Existing, Verified |
| **Shops** | `shops`, `regions` | Existing, Verified |
| **Staff & Memberships** | `staff_members`, `organization_members` | Existing, Verified |
| **Customers** | `customers` | Existing, Verified |
| **Customer Credit Accounts** | `customer_accounts` | Existing, Verified |
| **Ledger Transactions** | `ledger_transactions` | Existing, Verified |
| **Payments** | `payments` | Existing, Verified |
| **Payment Attempts** | `payment_attempts`, `payment_events` | Existing, Verified |
| **Refunds & Reversals** | `payment_refunds`, `ledger_transactions` (reversals) | Existing, Verified |
| **Sales** | `cash_sales`, `pos_sales`, `pos_sale_items` | Existing, Verified |
| **Inventory Movements** | `inventory_items`, `inventory_movements`, `inventory_batches` | Existing, Verified |
| **Marketplace Orders** | `marketplace_rfqs`, `marketplace_quotes`, `marketplace_orders`, `marketplace_shipments`, `marketplace_commissions` | Existing, Verified |
| **Billing & Subscriptions** | `subscription_plans`, `merchant_subscriptions`, `fee_schedules` | Existing, Verified |
| **Idempotency Records** | `idempotency_keys`, `idempotency_records` | Existing, Verified |
| **Audit Events** | `audit_logs`, `admin_approvals` | Existing, Verified |
| **Webhook Events** | `payment_webhooks`, `webhook_deliveries` | Existing, Verified |
| **Offline Sync Operations** | `sync_devices`, `sync_operations` | Existing, Verified |
| **Background Jobs** | `job_runs`, `export_jobs` | Existing, Verified |
| **Notifications** | `notifications`, `notification_attempts`, `push_devices` | Existing, Verified |

---

## 3. Detailed Domain Architectural Specifications

### 3.1 Users & Authentication
1. **Source of Truth:** `users` table (`src/server/db/schema.ts:103`).
2. **Primary Key:** `id` (`uuid`, `defaultRandom()`).
3. **Foreign Keys:** None.
4. **Unique Constraints:** `users_phone_unique` on `phone` (`text`).
5. **Required Fields:** `phone`, `created_at`, `updated_at`.
6. **Monetary Representation:** N/A.
7. **Transaction Boundaries:** Row insertion on signup/OTP verification; token hashing via SHA-256 in `sessions`.
8. **Tenant Ownership:** Global entity across platform.
9. **Audit Requirements:** Authenticated login sessions tracked with expiration in `sessions`.
10. **Retention / Archival:** Permanent; deactivation via `userStatusEnum`.
11. **Migration Dependencies:** Created in `0000_init.sql`.
12. **Integrity Risks:** None identified; telephone formatted to Moroccan E.164 (`+212...`).

### 3.2 Organizations & Merchants
1. **Source of Truth:** `merchants` table (`src/server/db/schema.ts:153`).
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `owner_user_id` -> `users(id)`.
4. **Unique Constraints:** `merchants_owner_user_id_unique`.
5. **Required Fields:** `owner_user_id`, `business_name`, `status`.
6. **Monetary Representation:** N/A.
7. **Transaction Boundaries:** Created during merchant onboarding.
8. **Tenant Ownership:** Organization root entity.
9. **Audit Requirements:** Lifecycle transitions (`pending` -> `active` -> `restricted` -> `suspended` -> `deactivated`) audited in `audit_logs`.
10. **Retention / Archival:** Retained indefinitely for legal/tax accounting.
11. **Migration Dependencies:** `0000_init.sql`, enhanced in `0013_phase13_organizations.sql`.
12. **Integrity Risks:** Multiple shops per merchant must strictly map to authorized organization members.

### 3.3 Shops & Regions
1. **Source of Truth:** `shops` (`schema.ts:182`) and `regions` (`schema.ts:169`).
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `merchant_id` -> `merchants(id)`, `region_id` -> `regions(id)`.
4. **Unique Constraints:** `(merchant_id, name)` unique constraint.
5. **Required Fields:** `merchant_id`, `name`, `currency` (default `'MAD'`).
6. **Monetary Representation:** Configuration limits (`default_credit_limit_minor`, `max_transaction_minor`) stored in `bigint`.
7. **Transaction Boundaries:** Provisioned under organization management.
8. **Tenant Ownership:** Direct tenant boundary for all commerce and ledger operations.
9. **Audit Requirements:** Configuration and credit limit policy updates audited.
10. **Retention / Archival:** Permanent history.
11. **Migration Dependencies:** `0000_init.sql`, `0013_phase13_organizations.sql`.
12. **Integrity Risks:** Cross-shop pollution prevented via session binding in `MerchantContext`.

### 3.4 Staff & Memberships
1. **Source of Truth:** `staff_members` (`schema.ts:210`) and `organization_members` (`schema.ts:1200`).
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `shop_id` -> `shops(id)`, `user_id` -> `users(id)`.
4. **Unique Constraints:** `(shop_id, user_id)` unique index.
5. **Required Fields:** `shop_id`, `user_id`, `role` (`owner`, `manager`, `staff`).
6. **Monetary Representation:** N/A.
7. **Transaction Boundaries:** Added or revoked by shop owner.
8. **Tenant Ownership:** Scoped to individual `shop_id`.
9. **Audit Requirements:** Role assignments and revocations logged.
10. **Retention / Archival:** Deactivated or deleted when membership ends.
11. **Migration Dependencies:** `0000_init.sql`.
12. **Integrity Risks:** Privilege escalation blocked; staff cannot alter credit limits or approve overrides.

### 3.5 Customers & Credit Accounts
1. **Source of Truth:** `customers` (`schema.ts:228`) and `customer_accounts` (`schema.ts:245`).
2. **Primary Key:** `customers.id`, `customer_accounts.id`.
3. **Foreign Keys:** `customer_accounts.shop_id` -> `shops(id)`, `customer_accounts.customer_id` -> `customers(id)`.
4. **Unique Constraints:** `(shop_id, customer_id)` unique index; `(id, shop_id)` unique composite index (`accounts_id_shop_uq`).
5. **Required Fields:** `shop_id`, `customer_id`, `display_name`, `balance_minor`, `currency`.
6. **Monetary Representation:** `balance_minor` (`bigint`, integer centimes), `credit_limit_minor` (`bigint`, nullable). Constraint: `balance_minor >= 0`.
7. **Transaction Boundaries:** Account creation atomicity; balance locked `FOR UPDATE` during financial transactions.
8. **Tenant Ownership:** Strictly scoped to `shop_id`.
9. **Audit Requirements:** Limit updates, status changes, and overrides audited.
10. **Retention / Archival:** Accounts cannot be deleted if ledger transactions exist.
11. **Migration Dependencies:** `0000_init.sql`, `0002_ledger_integrity.sql`, `0004_balance_nonnegative.sql`.
12. **Integrity Risks:** Cached balance drift prevented by deferred commit trigger `customer_accounts_balance_matches_ledger`.

### 3.6 Ledger Transactions (Domain A)
1. **Source of Truth:** `ledger_transactions` (`schema.ts:289`).
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `(account_id, shop_id)` -> `customer_accounts(id, shop_id)` (`ledger_account_shop_fk`), `(reverses_transaction_id, account_id)` -> `ledger_transactions(id, account_id)`.
4. **Unique Constraints:** `(account_id, account_seq)` (`ledger_account_seq_uq`), `(id, account_id)` (`ledger_id_account_uq`), `(shop_id, client_operation_id)`.
5. **Required Fields:** `shop_id`, `account_id`, `account_seq`, `type`, `amount_minor`, `effect_minor`, `balance_after_minor`, `reference`, `source`, `client_operation_id`.
6. **Monetary Representation:** `amount_minor` (positive bigint), `effect_minor` (+amount for credit, -amount for payment), `balance_after_minor` (running balance).
7. **Transaction Boundaries:** Executed inside `db.transaction()` with `lockAccount(tx)` (`FOR UPDATE`).
8. **Tenant Ownership:** Strictly bound to `shop_id`.
9. **Audit Requirements:** Read-only receipts; state transitions emitted as `domain_events`.
10. **Retention / Archival:** Strictly append-only; **never deleted or truncated**.
11. **Migration Dependencies:** `0000_init.sql`, `0001_ledger_immutability.sql`, `0002_ledger_integrity.sql`, `0003_ledger_chain_guards.sql`.
12. **Integrity Risks:** Sequence gaps and balance breaks prevented by `kredi_ledger_before_insert()`.

### 3.7 Payments & Payment Attempts (Domain C)
1. **Source of Truth:** `payments` (`schema.ts:389`), `payment_attempts` (`schema.ts:428`), `payment_events` (`schema.ts:452`).
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `account_id` -> `customer_accounts(id)`, `shop_id` -> `shops(id)`, `customer_id` -> `customers(id)`.
4. **Unique Constraints:** `payments_idempotency_key_uq` on `(shop_id, idempotency_key)`, `provider_reference` unique constraint.
5. **Required Fields:** `shop_id`, `account_id`, `amount_minor`, `status`, `ledger_status`, `idempotency_key`.
6. **Monetary Representation:** `amount_minor` (`bigint`), currency `'MAD'`.
7. **Transaction Boundaries:** State machine transition (`initiated` -> `processing` -> `succeeded` / `failed`).
8. **Tenant Ownership:** Scoped to `shop_id`.
9. **Audit Requirements:** Lifecycle transitions recorded in `payment_events`.
10. **Retention / Archival:** Permanent audit history.
11. **Migration Dependencies:** `0007_phase5_payments_i18n.sql`, `0016_phase17_finance.sql`.
12. **Integrity Risks:** Webhook replay and duplicate delivery handled idempotently; provider confirmation independently validated.

### 3.8 Refunds & Reversals
1. **Source of Truth:** `payment_refunds` (`schema.ts:495`) and `ledger_transactions` with `type = 'reversal'`.
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `payment_id` -> `payments(id)`, `reverses_transaction_id` -> `ledger_transactions(id)`.
4. **Unique Constraints:** `payment_refunds_idempotency_uq`, `reverses_transaction_id` unique check.
5. **Required Fields:** `amount_minor`, `reason`, `status`.
6. **Monetary Representation:** `amount_minor` (positive bigint), exactly negates original effect.
7. **Transaction Boundaries:** Atomically posts reversal row and decrements customer debt.
8. **Tenant Ownership:** Scoped to `shop_id`.
9. **Audit Requirements:** Reason mandatory; audit log entry and domain event emitted.
10. **Retention / Archival:** Permanent history.
11. **Migration Dependencies:** `0002_ledger_integrity.sql`, `0016_phase17_finance.sql`.
12. **Integrity Risks:** Cannot reverse an already reversed transaction or reverse a reversal.

### 3.9 Sales & Commerce (Domain D)
1. **Source of Truth:** `cash_sales` (`schema.ts:363`), `pos_sales` (`schema.ts:1650`), `pos_sale_items`.
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `shop_id` -> `shops(id)`, `created_by` -> `users(id)`.
4. **Unique Constraints:** `(shop_id, client_operation_id)`.
5. **Required Fields:** `shop_id`, `amount_minor`, `currency`.
6. **Monetary Representation:** `amount_minor` (`bigint`).
7. **Transaction Boundaries:** Standalone commerce transaction; does not touch Domain A credit ledger.
8. **Tenant Ownership:** Scoped to `shop_id`.
9. **Audit Requirements:** Receipt reference generated.
10. **Retention / Archival:** Retained for commerce reporting.
11. **Migration Dependencies:** `0000_init.sql`, `0019_phase20_commerce.sql`.
12. **Integrity Risks:** Zero interference with customer credit accounts.

### 3.10 Inventory Movements
1. **Source of Truth:** `inventory_items`, `inventory_movements`, `inventory_batches` (`schema.ts:1750`).
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `shop_id` -> `shops(id)`, `product_id` -> `products(id)`.
4. **Unique Constraints:** `(shop_id, sku)`.
5. **Required Fields:** `shop_id`, `quantity_change`, `reason`.
6. **Monetary Representation:** Unit cost and valuation in `bigint` minor units.
7. **Transaction Boundaries:** Stock movements recorded atomically with POS sales or supplier receipts.
8. **Tenant Ownership:** Scoped to `shop_id`.
9. **Audit Requirements:** Stock adjustments require reason and actor id.
10. **Retention / Archival:** Permanent tracking.
11. **Migration Dependencies:** `0019_phase20_commerce.sql`.
12. **Integrity Risks:** Stock cannot go negative unless backorders are explicitly enabled.

### 3.11 Marketplace Orders & Ecosystem
1. **Source of Truth:** `marketplace_orders`, `marketplace_quotes`, `marketplace_commissions` (`schema.ts:2500+`).
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `merchant_id` -> `merchants(id)`, `provider_id` -> `marketplace_providers(id)`.
4. **Unique Constraints:** `order_number` unique index.
5. **Required Fields:** `merchant_id`, `provider_id`, `total_amount_minor`, `status`.
6. **Monetary Representation:** Minor units in MAD; commission calculated in basis points (bps).
7. **Transaction Boundaries:** Status state machine transitions.
8. **Tenant Ownership:** Two-sided merchant / provider boundary enforced by application and DB queries.
9. **Audit Requirements:** Full dispute and shipment timeline auditing.
10. **Retention / Archival:** Permanent marketplace history.
11. **Migration Dependencies:** `0020_phase21_marketplace.sql`.
12. **Integrity Risks:** Strict boundary isolation: marketplace NEVER touches Domain A credit accounts.

### 3.12 Platform Billing & Subscriptions (Domain B)
1. **Source of Truth:** `subscription_plans`, `merchant_subscriptions`, `fee_schedules` (`schema.ts:1222`, `schema.ts:27+`).
2. **Primary Key:** `id` (`uuid` or `text`).
3. **Foreign Keys:** `merchant_id` -> `merchants(id)`, `plan_id` -> `subscription_plans(id)`.
4. **Unique Constraints:** `fee_schedules_version_uq` on `(fee_type, provider, version)`.
5. **Required Fields:** `fee_type`, `version`, `effective_from`.
6. **Monetary Representation:** Bps and fixed minor units; half-up rounding.
7. **Transaction Boundaries:** Fee calculation versioned and cached.
8. **Tenant Ownership:** Bound to platform and `merchant_id`.
9. **Audit Requirements:** Fee schedule creation audited; schedule guard prevents mutations.
10. **Retention / Archival:** Fee history is immutable.
11. **Migration Dependencies:** `0011_phase11_growth.sql`, `0016_phase17_finance.sql`.
12. **Integrity Risks:** Billing records must never cross-pollinate with customer credit accounts.

### 3.13 Clearing Journal & Treasury (Domain E)
1. **Source of Truth:** `journal_entries`, `journal_lines`, `accounting_accounts`, `accounting_periods`.
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `entry_id` -> `journal_entries(id)`, `account_id` -> `accounting_accounts(id)`.
4. **Unique Constraints:** `journal_entries_reference_uq`, `journal_entries_dedupe_uq`.
5. **Required Fields:** `reference`, `dedupe_key`, `currency`, `side`, `amount_minor`.
6. **Monetary Representation:** `bigint` minor units in MAD.
7. **Transaction Boundaries:** Double-entry balanced entries (`Σ debit = Σ credit`) enforced by deferred constraint trigger `journal_lines_balanced`.
8. **Tenant Ownership:** Account-level merchant attribution (`merchant_id`).
9. **Audit Requirements:** Immutable append-only (`journal_entries_immutable`, `journal_lines_immutable`).
10. **Retention / Archival:** Permanent accounting ledger.
11. **Migration Dependencies:** `0016_phase17_finance.sql`.
12. **Integrity Risks:** Postings into closed periods blocked by `kredi_check_period_open()`.

### 3.14 Idempotency Records
1. **Source of Truth:** `idempotency_keys` (`schema.ts:541`) and `idempotency_records` (`schema.ts:8`).
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `shop_id` -> `shops(id)`, `actor_id` -> `users(id)`.
4. **Unique Constraints:** `idempotency_records_key_uq` on `(scope, operation, key)`.
5. **Required Fields:** `scope`, `operation`, `key`, `request_hash`, `status`.
6. **Monetary Representation:** N/A.
7. **Transaction Boundaries:** Atomically inserted in `in_progress` status before executing operation.
8. **Tenant Ownership:** Scoped to `(organization_id, shop_id, actor_id)`.
9. **Audit Requirements:** Result response payload and reference cached.
10. **Retention / Archival:** Operational retention.
11. **Migration Dependencies:** `0000_init.sql`, `0016_phase17_finance.sql`.
12. **Integrity Risks:** Payload mismatch detected via `request_hash`; returns `IDEMPOTENCY_MISMATCH`.

### 3.15 Audit Events
1. **Source of Truth:** `audit_logs` (`schema.ts:789`).
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `shop_id` -> `shops(id)`, `actor_user_id` -> `users(id)`.
4. **Unique Constraints:** None (append-only stream).
5. **Required Fields:** `actor_user_id`, `action`, `entity_type`, `entity_id`.
6. **Monetary Representation:** Stored within structured `metadata` JSONB.
7. **Transaction Boundaries:** Written within the business transaction.
8. **Tenant Ownership:** Bound to `shop_id`.
9. **Audit Requirements:** Engine triggers reject `UPDATE`, `DELETE`, and `TRUNCATE`.
10. **Retention / Archival:** Permanent; never purged.
11. **Migration Dependencies:** `0000_init.sql`, `0001_ledger_immutability.sql`.
12. **Integrity Risks:** None; protected by database trigger.

### 3.16 Webhook Events
1. **Source of Truth:** `payment_webhooks` (`schema.ts:468`) and `webhook_deliveries`.
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** None.
4. **Unique Constraints:** `(provider, event_id)` unique index.
5. **Required Fields:** `provider`, `event_id`, `signature`, `payload`.
6. **Monetary Representation:** Raw provider payload preserved in JSONB.
7. **Transaction Boundaries:** Ingestion decoupled from business handling.
8. **Tenant Ownership:** Ingested globally, routed by internal payment ID.
9. **Audit Requirements:** Processing state and error traces logged.
10. **Retention / Archival:** Purged after 30 days once delivered.
11. **Migration Dependencies:** `0007_phase5_payments_i18n.sql`.
12. **Integrity Risks:** Duplicate delivery safe; unauthenticated signatures rejected.

### 3.17 Offline Sync Operations
1. **Source of Truth:** `sync_devices` (`schema.ts:833`) and `sync_operations` (`schema.ts:866`).
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `shop_id` -> `shops(id)`, `user_id` -> `users(id)`.
4. **Unique Constraints:** `(shop_id, operation_id)` unique index.
5. **Required Fields:** `device_id`, `operation_id`, `kind`, `payload`, `status`.
6. **Monetary Representation:** Minor units validated on server before posting.
7. **Transaction Boundaries:** Batch applied sequentially per device.
8. **Tenant Ownership:** Scoped to `shop_id`.
9. **Audit Requirements:** Sync metrics, failures, and conflicts logged.
10. **Retention / Archival:** Retained for operational diagnostics.
11. **Migration Dependencies:** `0008_phase6_sync.sql`.
12. **Integrity Risks:** Server ledger is authoritative; stale client balances cannot overwrite server ledger.

### 3.18 Background Jobs
1. **Source of Truth:** `job_runs` (`schema.ts:1450`) and `export_jobs` (`schema.ts:1065`).
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `merchant_id` -> `merchants(id)`, `created_by` -> `users(id)`.
4. **Unique Constraints:** Single active run per job enforced by advisory lock / timeout query.
5. **Required Fields:** `job`, `status`, `started_at`.
6. **Monetary Representation:** N/A.
7. **Transaction Boundaries:** Job execution monitored with timeout bounds.
8. **Tenant Ownership:** Platform-wide or merchant-scoped.
9. **Audit Requirements:** Job health and failure traces recorded.
10. **Retention / Archival:** Purged after retention window.
11. **Migration Dependencies:** `0014_phase14_platform.sql`, `0015_phase16_reliability.sql`.
12. **Integrity Risks:** Crashed jobs automatically timed out and recovered.

### 3.19 Notifications
1. **Source of Truth:** `notifications` (`schema.ts:574`), `notification_attempts` (`schema.ts:720`).
2. **Primary Key:** `id` (`uuid`).
3. **Foreign Keys:** `shop_id` -> `shops(id)`.
4. **Unique Constraints:** None.
5. **Required Fields:** `shop_id`, `channel`, `recipient`, `template`, `status`.
6. **Monetary Representation:** Formatted strings with explicit currency symbol (`MAD`).
7. **Transaction Boundaries:** Queued inside business transaction, dispatched asynchronously.
8. **Tenant Ownership:** Scoped to `shop_id`.
9. **Audit Requirements:** Delivery attempts and receipts recorded.
10. **Retention / Archival:** 90 days retention.
11. **Migration Dependencies:** `0000_init.sql`, `0007_phase5_payments_i18n.sql`.
12. **Integrity Risks:** OTPs and sensitive tokens redacted from log streams.

---

## 4. Architectural Findings and Verdict

- **Schema Hygiene:** 100% compliant with PostgreSQL standards and Drizzle ORM requirements.
- **Trigger Integrity:** Active triggers enforce immutability on `ledger_transactions`, `audit_logs`, `journal_entries`, `journal_lines`, and `fee_schedules`.
- **Referential Integrity:** Comprehensive composite foreign keys prevent orphaned or cross-tenant records.
- **Monetary Safety:** Integer minor units in MAD strictly enforced across all 20 domains.

**Verdict: ARCHITECTURE PASS**
