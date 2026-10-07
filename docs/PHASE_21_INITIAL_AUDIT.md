# KREDI Phase 21: Initial Architectural Audit
**Marketplace, Embedded Commerce Services & Merchant Ecosystem**

**Date:** 2026-10-07  
**Auditor:** Antigravity  
**Repository State:** Phases 1–20 verified in code (Commit baseline: working tree post-Phase 20)  
**Standard:** Read directly from executable code, migrations, tests, and active database triggers. No assumptions.

---

## 1. Executive Summary & Core Principle

KREDI Phase 21 evolves the platform from a Commerce Operating System into a controlled marketplace and embedded-services ecosystem. The non-negotiable rule governing this evolution is:

> **Marketplace activity must never directly modify financial records.**  
>
> ```text
> Marketplace 
>    ↓ 
> Service / Order 
>    ↓ 
> Commercial Transaction 
>    ↓ 
> Existing Payment Service (Phase 5/17)
>    ↓ 
> Existing Financial Domain (Phase 17)
>    ↓ 
> Authoritative Double-Entry Ledger (Domain A)
> ```
>
> **NEVER:** `Marketplace → Direct Ledger Mutation`.

---

## 2. Deep Audit of the 28 Architectural Areas

### 2.1 Existing Architecture
- **Structure:** Next.js 16 (App Router), Node.js, Drizzle ORM, PGlite (local WASM) / PostgreSQL.
- **Layering:** Strictly decoupled into `src/server/auth`, `src/server/domain`, `src/server/commerce`, `src/server/finance`, `src/server/network`, `src/server/intelligence`, `src/server/org`, `src/server/admin`, `src/server/webhooks`, `src/server/resilience`, `src/server/integrity`.
- **Verdict:** Clean separation of concerns with strict domain boundaries.

### 2.2 Domain Boundaries
- **Financial Source of Truth (docs/FINANCIAL_SOURCE_OF_TRUTH.md):**
  - **Domain A (Customer Credit Ledger):** `ledger_transactions`, `customer_accounts`. Immutable cryptographic running balance, DB-level triggers (`kredi_check_account_balance`, `ledger_transactions_chain`).
  - **Domain B (Platform Billing):** `subscriptions`, `subscription_plans`.
  - **Domain C (Provider Processing):** `payments`, `payment_attempts`, `payment_refunds`.
  - **Domain D (Settlement & Clearing):** `settlement_batches`, `settlement_items`, `journal_entries`.
- **Commerce OS (Phase 20):** `products`, `inventory_movements`, `stock_levels`, `sales`, `orders`, `suppliers`, `purchase_orders`.
- **Network & Connections (Phase 19):** `network_memberships`, `network_connections`, `network_consents`, `network_invitations`.
- **Partners (Phase 14):** `partner_apps`, `merchant_partner_installations`, `partner_access_tokens`.
- **Marketplace Boundary:** Marketplace is an orchestration and relationship layer between Merchants and Providers. It produces quotes, orders, and commercial commitments. It **never writes to Domain A**.

### 2.3 Database Schema (Drizzle ORM)
- **Migrations:** 20 migrations (`drizzle/0000_init.sql` through `0019_phase20_commerce.sql`).
- **Data Integrity:** Strict UUID primary keys, check constraints on statuses/types, foreign key references, and deferred constraint triggers preventing balance tampering.
- **Marketplace Extension:** Requires migration `0020_phase21_marketplace.sql` defining marketplace providers, categories, listings, quotes, orders, commissions, reviews, disputes, and consent.

### 2.4 API Routes
- **Merchant Surface:** `src/app/api/m/*` (carnet, sales, pos, crm, sync, inventory, etc.).
- **Customer Surface:** `src/app/api/c/*`, `src/app/c/*` (statements, connections, profile).
- **Public & Partner Surface:** `src/app/api/v1/*`, `src/app/api/partner/*`, `src/app/api/qr/*`.
- **Admin Surface:** `src/app/api/admin/*` (merchants, shops, transactions, payments, intelligence, finance, incidents, support).
- **Marketplace API Strategy:**
  - Merchant discovery & ordering under `src/app/api/m/marketplace/*`.
  - Provider management under `src/app/api/provider/*` or `src/app/api/marketplace/*`.
  - Admin governance under `src/app/api/admin/marketplace/*`.

### 2.5 Service Layer
- Domain services receive `(db: Db | Executor, ctx: MerchantContext | Actor, input: ...)`.
- All writes are transactional via `db.transaction(async (tx) => { ... })`.
- Audit logs and domain events are emitted within the same database transaction.

### 2.6 Authentication
- Built on Moroccan phone numbers (`+212`), OTP verification with sliding-window rate limits, hashed session tokens (`sha256(token)`), and short-lived admin sessions.
- **Reusability:** 100% reusable. Marketplace providers are authentic organizations (`merchants` / `users`) authenticated via the existing session mechanism.

### 2.7 Role-Based Access Control (RBAC)
- Shop-level RBAC: `StaffRole` (`owner`, `manager`, `staff`) with 33 permissions in `src/server/auth/permissions.ts`.
- Platform admin RBAC: `ADMIN_ROLES` and `ADMIN_PERMISSIONS` in `src/server/admin/rbac.ts`.
- **Extension Needed:** Add marketplace permissions (`marketplace.browse`, `marketplace.order`, `marketplace.quote`, `marketplace.manage`, `admin:marketplace.verify`, `admin:marketplace.dispute`).

### 2.8 Organization Scopes
- `merchants` table acts as the legal organization/enterprise tenant.
- Multi-shop scoping via `shops` table.
- `src/server/org/scope.ts` enforces tenant boundary isolation.

### 2.9 Shop Scopes
- Operations, cash registers, inventories, and customer accounts are strictly shop-scoped (`shop_id`).
- Marketplace orders are placed by a shop within an organization.

### 2.10 Network Infrastructure (Phase 19)
- `network_connections`: Cryptographic invitation and consent-based connection between entities.
- `network_consents`: Explicit, auditable data-sharing scopes (`identity_sharing`, `contact_sharing`, etc.).
- **Reusability:** Core foundation for Merchant ↔ Provider relationships.

### 2.11 Partner Infrastructure (Phase 14)
- `partner_apps`: External client apps with clientId, clientSecretHash, requested/approved scopes, and lifecycle states (`applied` → `review` → `approved` → `sandbox` → `active` → `suspended` → `revoked`).
- `partner_access_tokens`: Installation-scoped hashed tokens.
- **Reusability:** Ecosystem technology providers (delivery aggregators, accounting software) link directly through this partner foundation.

### 2.12 Marketplace-Related Existing Functionality
- **Existing:** `suppliers` table (Phase 20) with supplier-product links; `purchase_orders` (Phase 20); `partner_apps` (Phase 14); `network_connections` (Phase 19).
- **Missing:** Formal Marketplace Provider directory, marketplace listings, service offers, formal RFQ/quote negotiation workflow, marketplace order lifecycle, commission engine, ratings/reviews, and dispute arbitration.

### 2.13 Payment Architecture (Phase 5 & 17)
- `payments`, `payment_attempts`, `payment_refunds`.
- Multi-provider adapter with HMAC webhook verification and idempotency keys.
- **Reusability:** Marketplace orders that require payment trigger existing `initiatePayment` or commercial checkout flows. Never an independent payment engine.

### 2.14 Billing Architecture (Phase 17)
- `subscriptions`, `subscription_plans`, versioned fee schedules (`fee_schedules`).
- **Reusability:** Commission schedules can follow the versioned fee calculation model.

### 2.15 Ledger (Domain A)
- Immutable, cryptographically chained double-entry ledger (`ledger_transactions`).
- Strictly prohibited from direct modification by Marketplace.

### 2.16 Sales (Phase 20)
- `sales`, `sale_lines`, `sale_tenders`, `sale_returns`.
- Cash sales, credit sales, itemized carts.

### 2.17 Inventory (Phase 20)
- `inventory_movements`, `stock_levels`, `stock_locations`.
- Every stock change is an immutable movement (`PURCHASE`, `SALE`, `RETURN`, `ADJUSTMENT`).
- Marketplace supplier orders update inventory ONLY through authoritative `purchaseReceipt` movements upon verified physical arrival.

### 2.18 Suppliers (Phase 20)
- `suppliers`, `supplier_products`. Currently internal to the merchant's own procurement.
- **Extension:** Can link to verified Marketplace Providers (`provider_id` reference).

### 2.19 Procurement (Phase 20)
- `purchase_orders`, `purchase_order_lines`, `purchase_receipts`.
- 4-eyes approval workflow for orders above threshold.
- Reusable as the receiving end of a marketplace supplier order!

### 2.20 Orders (Phase 20)
- `orders`, `order_lines`, `order_events`.
- Reusable channel enum (`in_store`, `online`, `qr`, `partner`, `delivery`).

### 2.21 Notifications (Phase 4)
- `notifications`: Multi-channel SMS/WhatsApp queue with delivery tracking, localized templates, and rate limits.
- 100% reusable for marketplace order alerts, quote submissions, and delivery updates.

### 2.22 Offline Synchronization (Phase 6 & 20)
- IndexedDB offline queue on client; `sync_operations` on server.
- Marketplace browsing can be cached offline; financial and commitment actions require authoritative online confirmation with idempotency keys.

### 2.23 Event Bus (Phase 4/16)
- `domain_events` and `emit()` function with transactional outbox pattern.
- 100% reusable for emitting structured `marketplace.*` events.

### 2.24 Webhooks (Phase 14)
- `webhooks`, `webhook_deliveries` with signed HMAC payloads and automatic exponential retries.
- Reusable for notifying external providers of quote requests and orders.

### 2.25 API Platform (Phase 14)
- REST APIs with HMAC signature and Bearer token authentication.

### 2.26 Analytics & Metrics
- Prometheus-style counters (`src/server/metrics.ts`), business intelligence reporting.

### 2.27 AI & Intelligence (Phases 12 & 18)
- Rule-based and classifier intelligence with strict guardrails:
  `READ → RECOMMEND → CONFIRM → DETERMINISTIC EXECUTION → AUDIT`.
- AI never places orders or moves funds autonomously.

### 2.28 Admin Console & Audit Logs
- `/admin` operations console with RBAC.
- `audit_logs`: append-only, tamper-evident audit trail with actor, action, entity, and request ID.

---

## 3. Findings Matrix: What Already Exists vs. What Must Be Built

| Architectural Area | Status | Reusability | Phase 21 Action |
|---|---|---|---|
| **Identity & Auth** | Built | 100% Reusable | Reuse `users`, `sessions`, `merchants`, `shops`. Providers are registered organizations. |
| **RBAC** | Built | Extensible | Add marketplace-specific permissions for merchant staff and admin roles. |
| **Financial Ledger** | Built | Critical Boundary | **DO NOT TOUCH.** Prohibit direct mutation by static analysis test. |
| **Payments** | Built | 100% Reusable | Route order payments through existing Phase 5/17 payment service. |
| **Network & Consent** | Built | 100% Reusable | Reuse `network_connections` & `network_consents` for Merchant ↔ Provider relationships. |
| **Partners** | Built | 100% Reusable | Reuse `partner_apps` for technical ecosystem integrations. |
| **Procurement & POs** | Built | Extensible | Link Marketplace Supplier Orders directly into `purchase_orders` & `purchase_receipts`. |
| **Marketplace Provider Model** | Missing | To Build | Create `marketplace_providers` with explicit verification lifecycle (`applied` → `verified` → `active`). |
| **Marketplace Listings & Services** | Missing | To Build | Create `marketplace_listings`, `marketplace_categories`, `marketplace_offers`. |
| **Quotation Engine (RFQ)** | Missing | To Build | Create `marketplace_quotes` with immutable versioning (`requested` → `quoted` → `accepted`). |
| **Marketplace Orders** | Missing | To Build | Create `marketplace_orders` with clear commercial lifecycle and payment integration. |
| **Logistics Tracking** | Missing | To Build | Create `marketplace_shipments` tracking lifecycle (`requested` → `in_transit` → `delivered`). |
| **Commissions** | Missing | To Build | Create `marketplace_commissions` with reproducible, versioned calculation records. |
| **Reviews & Ratings** | Missing | To Build | Create `marketplace_reviews` restricted to verified completed order participants. |
| **Disputes** | Missing | To Build | Create `marketplace_disputes` with evidence log and resolution workflows. |
| **Admin Marketplace Suite** | Missing | To Build | Extend admin dashboard with `/admin/marketplace` for provider verification and oversight. |
| **Merchant Marketplace UI** | Missing | To Build | Simple, mobile-first marketplace browsing and ordering at `/m/marketplace`. |

---

## 4. Unsafe Anti-Patterns Strictly Prohibited

1. **NO Direct Ledger Writes:** No code in `src/server/marketplace/` may write to `ledger_transactions`, `customer_accounts.balance_minor`, or `cash_sales`.
2. **NO Fake Verifications:** Providers must never display "Verified" without an explicit `verified_at` record signed by an authorized platform admin.
3. **NO Autonomous AI Mutations:** AI recommendations cannot place orders, accept quotes, or disburse funds without explicit merchant human confirmation.
4. **NO Customer PII Exposure:** Retail customer identities, phone numbers, and balances must never be leaked to marketplace providers or competitors.
5. **NO Unchecked Stock Fluctuations:** Orders do not blindly increment inventory; stock levels change strictly through authoritative `purchaseReceipt` inventory movements.
6. **NO Hardcoded Settlement Actions:** Provider payout batches must follow Phase 17 settlement rules and remain separate from merchant credit balances.

---

## 5. Architectural Blueprint for Phase 21

### 5.1 Domain Layer (`src/server/marketplace/`)
- `provider.ts`: Provider registration, verification lifecycle, profile management.
- `catalog.ts`: Categories, listings, service packages, product offers.
- `quotes.ts`: Request for Quote (RFQ), quote generation, immutable acceptance.
- `orders.ts`: Marketplace order placement, state transitions, fulfillment coordination.
- `logistics.ts`: Dispatch requests, carrier assignment, tracking events, proof of delivery.
- `commission.ts`: Versioned commission calculation rules and audit records.
- `reviews.ts`: Transaction-gated ratings, moderation, provider responses.
- `disputes.ts`: Evidence collection, arbitration, and resolution tracking.
- `analytics.ts`: Marketplace GMV, category adoption, provider performance metrics.

### 5.2 Database Migration (`drizzle/0020_phase21_marketplace.sql`)
Will introduce:
- `marketplace_categories`
- `marketplace_providers`
- `marketplace_provider_verifications`
- `marketplace_listings`
- `marketplace_offers`
- `marketplace_quotes` & `marketplace_quote_lines`
- `marketplace_orders` & `marketplace_order_lines`
- `marketplace_shipments` & `marketplace_shipment_events`
- `marketplace_commissions`
- `marketplace_reviews`
- `marketplace_disputes` & `marketplace_dispute_events`

### 5.3 UI & API Surfaces
- **Merchant App (`/m/marketplace`):**
  - Mobile-first, low-literacy friendly, French/Arabic (RTL) localized.
  - Browse verified suppliers and business services (accounting, POS maintenance, logistics).
  - Request quotes, review offers, confirm orders with one tap.
- **Admin Console (`/admin/marketplace`):**
  - Provider onboarding & verification desk.
  - Commission policy settings & marketplace analytics.
  - Dispute arbitration center.
- **REST APIs (`/api/m/marketplace/*`, `/api/admin/marketplace/*`).

---

## 6. Audit Conclusion & Gate Sign-Off

The existing KREDI architecture (Phases 1–20) is robust, modular, and strictly partitioned. The foundation is fully capable of hosting Phase 21 as a native extension without duplicating identity, payments, ledger, or notifications.

**Status:** Initial Architectural Audit Complete. Ready to proceed with Schema Migration & Core Implementation.
