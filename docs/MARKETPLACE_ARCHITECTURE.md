# KREDI Phase 21: Marketplace & Embedded Commerce Services Architecture

## 1. Executive Summary & Purpose

KREDI Phase 21 evolves the KREDI platform from a solitary Commerce Operating System into a controlled marketplace and embedded-services ecosystem. The marketplace allows neighbourhood merchants, shopkeepers, and enterprises to discover, evaluate, negotiate with, and transact with approved commerce service providers across Morocco, including:
- **Suppliers & Wholesalers**: Raw materials, consumer goods, food & beverage distributor catalogs.
- **Logistics & Delivery**: Route couriers, cold chain freight, city-wide express transit.
- **Business & Professional Services**: Certified accounting (fiduciaire), legal, POS maintenance, and tech equipment installers.

The fundamental architectural principle of Phase 21 is:
**The marketplace is an orchestration extension of KREDI's existing architecture, NOT a duplicate platform.** 
Identity, tenancy, shops, authorization (RBAC), payments, credit ledger, inventory, audit logs, and notification channels remain authoritative in their respective Phase 1–20 domains.

---

## 2. Architectural Boundaries & Domain Isolation

```
┌────────────────────────────────────────────────────────────────────────┐
│                        MERCHANT / ADMIN APPS                           │
│   (Next.js App Router: /m/marketplace, /m/quotes, /admin/marketplace)  │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   │ HTTPS / JSON API
┌──────────────────────────────────▼─────────────────────────────────────┐
│                      MARKETPLACE DOMAIN (Phase 21)                     │
│  ┌───────────────────┐  ┌───────────────────┐  ┌────────────────────┐  │
│  │ Provider & KYC    │  │ Catalog & Search  │  │ RFQ & Quotes       │  │
│  └───────────────────┘  └───────────────────┘  └────────────────────┘  │
│  ┌───────────────────┐  ┌───────────────────┐  ┌────────────────────┐  │
│  │ Marketplace Orders│  │ Logistics Track   │  │ Disputes & Reviews │  │
│  └───────────────────┘  └───────────────────┘  └────────────────────┘  │
│  ┌───────────────────┐                                                 │
│  │ Commission Engine │                                                 │
│  └───────────────────┘                                                 │
└─────────────┬─────────────────────┬──────────────────────┬─────────────┘
              │                     │                      │
              ▼                     ▼                      ▼
┌─────────────────────────┐ ┌───────────────┐ ┌──────────────────────────┐
│ DOMAIN A: FINANCIAL     │ │ DOMAIN B: COM.│ │ DOMAIN C: TENANCY & AUTH │
│ - Customer Accounts     │ │ - Sales       │ │ - Organizations & Shops  │
│ - Ledger Transactions   │ │ - Inventory   │ │ - Roles & RBAC           │
│ - Credit Limits         │ │ - Purchase Ord│ │ - Sessions & KYC         │
│ *ZERO DIRECT MUTATIONS* │ │ - Suppliers   │ │                          │
└─────────────────────────┘ └───────────────┘ └──────────────────────────┘
```

### Critical Financial Boundary
Marketplace activity **must never directly modify financial records** (`ledger_transactions`, `customer_accounts.balance_minor`).
The non-negotiable flow:
```
Marketplace Request / RFQ
         ↓
Marketplace Order
         ↓
Commercial Transaction (Checkout / Purchase Order / Supplier Invoice)
         ↓
Authoritative Payment Service (Domain B / Phase 5 / Phase 17)
         ↓
Authoritative Financial Domain & Trigger Constraints (Domain A)
         ↓
Cryptographic Hash-Chained Double-Entry Ledger
```
Direct writes from `src/server/marketplace/*` into `ledger_transactions` are prevented by architecture, and statically/dynamically asserted via automated test suites (`tests/phase21/financial-invariants.test.ts`).

---

## 3. Core Component Overview

1. **Provider Registry (`src/server/marketplace/provider.ts`)**:
   Manages supplier/partner registration, legal business details (Moroccan ICE, RC, Tax ID), service operational regions, and a strict verification lifecycle (`applied` → `under_review` → `verified` → `active` → `suspended` → `revoked`).
2. **Catalog & Search Engine (`src/server/marketplace/catalog.ts`)**:
   Hierarchical marketplace categories, multi-tenant listings (products and professional services), price units, Moroccan regional filtering, and contextual offers/discounts.
3. **RFQ & Quotation Engine (`src/server/marketplace/quotes.ts`)**:
   Enables merchants to submit Requests for Quote with specific lines and delivery addresses. Providers counter with binding, time-expiring, versioned unit prices, fees, and tax calculations.
4. **Order Management System (`src/server/marketplace/orders.ts`)**:
   Supports both quote-backed and catalog direct orders, tracking end-to-end statuses (`draft` → `submitted` → `confirmed` → `processing` → `fulfilling` → `completed`). Enforces client idempotency keys (`client_operation_id`).
5. **Logistics & Track-and-Trace (`src/server/marketplace/logistics.ts`)**:
   Provides tracking references, estimated delivery dates, multi-stage shipment milestones (`requested`, `pickup_scheduled`, `in_transit`, `delivered`), and cryptographic Proof-of-Delivery timestamps.
6. **Reviews & Reputation Guard (`src/server/marketplace/reviews.ts`)**:
   Eliminates review fraud by enforcing that only confirmed merchants with `completed` orders can post reviews. Updates provider statistics atomically, and provides an official response workflow for providers.
7. **Dispute Resolution Architecture (`src/server/marketplace/disputes.ts`)**:
   Tracks grievances with evidentiary audit trails, participant claims, and admin step-up actions (`resolved`, `rejected`) without allowing direct ledger mutations.
8. **Commission & Settlement Calculator (`src/server/marketplace/commission.ts`)**:
   Computes platform fees using deterministic, versioned basis points rules (e.g. 250 bps = 2.5%), preserving immutable commercial calculation records.

---

## 4. Multi-Tenant Isolation & Zero Trust

- Every query scopes data against `merchantId` and `shopId` from the verified session context.
- Providers can only view quotes, orders, and reviews directed to their own verified `providerId`.
- Unverified, suspended, or revoked providers are automatically excluded from public marketplace search queries (`WHERE is_verified = true AND status = 'active'`).
- Platform Admin operations require explicitly elevated `marketplace.verify` or `marketplace.dispute` permissions validated through `assertAdminSession`.
