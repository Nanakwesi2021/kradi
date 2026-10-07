# KREDI Phase 21: Marketplace Domain Model

## 1. Entity-Relationship Model Overview

The Phase 21 Marketplace domain introduces 15 relational tables in PostgreSQL / PGlite, fully integrated via foreign keys into the authoritative KREDI tenancy, shop, merchant, and user tables.

```
┌────────────────────────┐
│ marketplaceCategories  │
└───────────┬────────────┘
            │ 1:N
┌───────────▼────────────┐        1:N        ┌───────────────────────────────────┐
│  marketplaceListings   │◄──────────────────┤       marketplaceProviders        │
└───────────┬────────────┘                   └─────────────────┬─────────────────┘
            │ 1:N                                              │ 1:N
┌───────────▼────────────┐                   ┌─────────────────▼─────────────────┐
│   marketplaceOffers    │                   │ marketplaceProviderVerifications  │
└────────────────────────┘                   └───────────────────────────────────┘

┌────────────────────────┐        1:N        ┌───────────────────────────────────┐
│   marketplaceQuotes    │──────────────────►│       marketplaceQuoteLines       │
└───────────┬────────────┘                   └───────────────────────────────────┘
            │ 1:1 (optional origin)
┌───────────▼────────────┐        1:N        ┌───────────────────────────────────┐
│   marketplaceOrders    │──────────────────►│       marketplaceOrderLines       │
└─────┬─────────────┬────┘                   └───────────────────────────────────┘
      │ 1:N         │ 1:1
      │             └────────────────────────┐
┌─────▼──────────────────┐             ┌─────▼──────────────────┐
│  marketplaceShipments  │             │ marketplaceCommissions │
└─────┬──────────────────┘             └────────────────────────┘
      │ 1:N
┌─────▼──────────────────┐             ┌────────────────────────┐
│marketplaceShipmentEvent│             │   marketplaceReviews   │
└────────────────────────┘             └────────────────────────┘
                                       ┌────────────────────────┐
                                       │  marketplaceDisputes   │
                                       └─────┬──────────────────┘
                                             │ 1:N
                                       ┌─────▼──────────────────┐
                                       │marketplaceDisputeEvents│
                                       └────────────────────────┘
```

---

## 2. Entity Specifications

### `marketplace_categories`
- `id` (text, PK): e.g. `cat_food_beverage`, `cat_logistics`, `cat_accounting`.
- `slug` (text, unique): URL and search filter friendly slug.
- `name_fr`, `name_ar`, `name_en` (text): Full trilingual Moroccan naming.
- `parent_id` (text, nullable): Hierarchical self-reference.
- `icon` (text): Lucide icon identifier.
- `sort_order` (integer): Display order.
- `is_active` (boolean): Visibility control.

### `marketplace_providers`
- `id` (text, PK): `mp_prov_...`
- `merchant_id` (text, FK `merchants.id`): Backing KREDI merchant identity.
- `organization_id` (text, nullable): Enterprise organization ID.
- `business_name`, `legal_name`, `ice`, `rc`, `tax_id` (text): Official Moroccan legal identifiers.
- `category` (text): `supplier` | `distributor` | `logistics` | `pos_hardware` | `services` | `accounting`.
- `operating_regions` (jsonb): Array of Moroccan regions (e.g. `['Casablanca-Settat', 'Rabat-Salé-Kénitra']`).
- `status` (text): `applied` | `under_review` | `verified` | `active` | `suspended` | `revoked`.
- `is_verified` (boolean): Strict verification state flag.
- `rating_avg_x100` (integer): Cached average rating multiplied by 100 (e.g. 485 = 4.85).
- `rating_count` (integer): Number of completed reviews.

### `marketplace_provider_verifications`
- `id` (text, PK): `mp_vlog_...`
- `provider_id` (text, FK): Target provider.
- `from_status`, `to_status` (text): Transition edge.
- `verified_by_user_id` (text, FK `users.id`): Platform administrator actor.
- `notes` (text): Human audit documentation.
- `document_refs` (jsonb): Attached legal document hashes.

### `marketplace_listings`
- `id` (text, PK): `mp_list_...`
- `provider_id` (text, FK): Owning provider.
- `category_id` (text, FK): Classification category.
- `title`, `description` (text): Trilingual/localized copy.
- `type` (text): `product` | `service`.
- `price_minor` (integer): Base catalog price in centimes (MAD minor).
- `currency` (text): ISO-4217, default `'MAD'`.
- `price_unit` (text): `'unit'`, `'kg'`, `'carton'`, `'pallet'`, `'hour'`, `'month'`.
- `min_order_quantity` (integer): Minimum purchase requirement.
- `regions_served` (jsonb): Geographically available regions.
- `is_active` (boolean): Active state.

### `marketplace_offers`
- `id` (text, PK): `mp_ofr_...`
- `listing_id` (text, FK): Associated listing.
- `title` (text): Special offer title (e.g. "Bulk Ramadan Special").
- `discount_bps` (integer): Basis points discount off base price.
- `min_quantity` (integer): Volume trigger.
- `valid_from`, `valid_until` (timestamp): Promotional duration.

### `marketplace_quotes` & `marketplace_quote_lines`
- Implements the formal B2B Request-For-Quote workflow.
- `status`: `requested` → `quoted` → `accepted` | `rejected` | `expired` | `cancelled`.
- Contains line-level items with unit prices, fee totals, tax calculations, and a binding `valid_until` timestamp.

### `marketplace_orders` & `marketplace_order_lines`
- `status`: `draft` → `submitted` → `confirmed` → `processing` → `fulfilling` → `completed` | `cancelled` | `disputed`.
- Tracks `quote_id` if spawned from an RFQ.
- Includes `client_operation_id` for offline queue idempotent deduplication.

### `marketplace_shipments` & `marketplace_shipment_events`
- Manages tracking numbers, logistics partner carrier codes, estimated delivery dates, and multi-checkpoint events (`requested` → `pickup_scheduled` → `in_transit` → `delivered`).

### `marketplace_commissions`
- Deterministic records of platform commission in minor units (`commission_minor`), calculation basis points (`rate_bps`), rule versions, and settlement statuses (`pending` → `eligible` → `settled`).

### `marketplace_reviews`
- Constrained strictly to `completed` orders. Stores ratings 1–5, text, provider official reply, and status (`published` | `flagged` | `hidden`).

### `marketplace_disputes` & `marketplace_dispute_events`
- Manages structured dispute resolution between merchants and providers with timeline events, claims, evidence, and admin determinations.
