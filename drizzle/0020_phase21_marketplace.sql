-- Phase 21: Marketplace, Embedded Commerce Services & Merchant Ecosystem
--
-- Providers, categories, listings, offers, quotes, orders, shipments,
-- commissions, reviews, disputes.
-- Critical boundary: Marketplace NEVER touches Domain A (ledger_transactions).

CREATE TABLE IF NOT EXISTS marketplace_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  name_ar text,
  description text,
  kind text NOT NULL,
  icon text,
  sort_order integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  name text NOT NULL,
  name_search text NOT NULL DEFAULT '',
  slug text NOT NULL UNIQUE,
  description text,
  logo_url text,
  category_codes jsonb NOT NULL DEFAULT '[]'::jsonb,
  business_registration text,
  ice text,
  phone text NOT NULL,
  email text NOT NULL,
  support_email text,
  operating_regions jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'applied',
  status_reason text,
  verification_tier text NOT NULL DEFAULT 'standard',
  verified_at timestamp with time zone,
  verified_by uuid REFERENCES users(id),
  rating_avg integer NOT NULL DEFAULT 0,
  rating_count integer NOT NULL DEFAULT 0,
  order_count integer NOT NULL DEFAULT 0,
  commission_rate_bp integer NOT NULL DEFAULT 200,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_providers_status_idx ON marketplace_providers (status, rating_avg);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_providers_name_search_idx ON marketplace_providers (name_search);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_provider_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES marketplace_providers(id),
  from_status text,
  to_status text NOT NULL,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  tier text NOT NULL,
  documents_verified jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_listings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES marketplace_providers(id),
  category_code text NOT NULL REFERENCES marketplace_categories(code),
  title text NOT NULL,
  title_search text NOT NULL DEFAULT '',
  description text,
  unit text NOT NULL DEFAULT 'unit',
  min_order_qty_milli bigint NOT NULL DEFAULT 1000,
  price_minor bigint,
  pricing_model text NOT NULL DEFAULT 'fixed',
  currency text NOT NULL DEFAULT 'MAD',
  lead_time_days integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'published',
  inventory_sync_enabled boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_listings_provider_idx ON marketplace_listings (provider_id, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_listings_search_idx ON marketplace_listings (category_code, status);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid NOT NULL REFERENCES marketplace_listings(id),
  title text NOT NULL,
  description text,
  discount_bp integer,
  fixed_price_minor bigint,
  min_quantity_milli bigint NOT NULL DEFAULT 1000,
  valid_from timestamp with time zone NOT NULL DEFAULT now(),
  valid_until timestamp with time zone,
  active boolean NOT NULL DEFAULT true,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE,
  provider_id uuid NOT NULL REFERENCES marketplace_providers(id),
  shop_id uuid NOT NULL REFERENCES shops(id),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  listing_id uuid REFERENCES marketplace_listings(id),
  status text NOT NULL DEFAULT 'requested',
  version integer NOT NULL DEFAULT 1,
  request_notes text,
  provider_notes text,
  subtotal_minor bigint NOT NULL DEFAULT 0,
  tax_minor bigint NOT NULL DEFAULT 0,
  shipping_minor bigint NOT NULL DEFAULT 0,
  total_minor bigint NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'MAD',
  valid_until timestamp with time zone,
  accepted_at timestamp with time zone,
  accepted_by uuid REFERENCES users(id),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_quotes_shop_idx ON marketplace_quotes (shop_id, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_quotes_provider_idx ON marketplace_quotes (provider_id, status);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_quote_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id uuid NOT NULL REFERENCES marketplace_quotes(id),
  listing_id uuid REFERENCES marketplace_listings(id),
  description text NOT NULL,
  qty_milli bigint NOT NULL,
  unit text NOT NULL,
  unit_price_minor bigint NOT NULL,
  line_total_minor bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_quote_lines_quote_idx ON marketplace_quote_lines (quote_id);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number text NOT NULL UNIQUE,
  provider_id uuid NOT NULL REFERENCES marketplace_providers(id),
  shop_id uuid NOT NULL REFERENCES shops(id),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  quote_id uuid REFERENCES marketplace_quotes(id),
  purchase_order_id uuid REFERENCES purchase_orders(id),
  payment_id uuid REFERENCES payments(id),
  client_operation_id text NOT NULL,
  status text NOT NULL DEFAULT 'submitted',
  subtotal_minor bigint NOT NULL,
  shipping_minor bigint NOT NULL DEFAULT 0,
  tax_minor bigint NOT NULL DEFAULT 0,
  total_minor bigint NOT NULL,
  currency text NOT NULL DEFAULT 'MAD',
  payment_status text NOT NULL DEFAULT 'pending',
  fulfillment_status text NOT NULL DEFAULT 'unfulfilled',
  shipping_address jsonb,
  delivery_notes text,
  cancellation_reason text,
  completed_at timestamp with time zone,
  cancelled_at timestamp with time zone,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_orders_shop_op_uq ON marketplace_orders (shop_id, client_operation_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_orders_shop_status_idx ON marketplace_orders (shop_id, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_orders_provider_status_idx ON marketplace_orders (provider_id, status);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES marketplace_orders(id),
  listing_id uuid REFERENCES marketplace_listings(id),
  description text NOT NULL,
  unit text NOT NULL,
  qty_milli bigint NOT NULL,
  unit_price_minor bigint NOT NULL,
  line_total_minor bigint NOT NULL,
  product_id uuid REFERENCES products(id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_order_lines_order_idx ON marketplace_order_lines (order_id);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES marketplace_orders(id),
  carrier_provider_id uuid REFERENCES marketplace_providers(id),
  tracking_reference text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'requested',
  estimated_delivery_at timestamp with time zone,
  delivered_at timestamp with time zone,
  proof_of_delivery_url text,
  recipient_signature_name text,
  last_error text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_shipments_order_idx ON marketplace_shipments (order_id);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_shipment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id uuid NOT NULL REFERENCES marketplace_shipments(id),
  from_status text,
  to_status text NOT NULL,
  location text,
  description text NOT NULL,
  actor_user_id uuid REFERENCES users(id),
  created_at timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_shipment_events_shipment_idx ON marketplace_shipment_events (shipment_id, created_at);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_commissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES marketplace_orders(id),
  provider_id uuid NOT NULL REFERENCES marketplace_providers(id),
  rule_version text NOT NULL DEFAULT 'v1',
  rate_bp integer NOT NULL,
  order_amount_minor bigint NOT NULL,
  commission_amount_minor bigint NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  settlement_batch_id uuid REFERENCES settlement_batches(id),
  cleared_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_commissions_order_uq ON marketplace_commissions (order_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_commissions_provider_idx ON marketplace_commissions (provider_id, status);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES marketplace_orders(id),
  provider_id uuid NOT NULL REFERENCES marketplace_providers(id),
  shop_id uuid NOT NULL REFERENCES shops(id),
  author_user_id uuid NOT NULL REFERENCES users(id),
  rating integer NOT NULL,
  title text,
  body text,
  provider_reply text,
  replied_at timestamp with time zone,
  replied_by uuid REFERENCES users(id),
  status text NOT NULL DEFAULT 'published',
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_reviews_order_uq ON marketplace_reviews (order_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_reviews_provider_idx ON marketplace_reviews (provider_id, status, rating);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_disputes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE,
  order_id uuid NOT NULL REFERENCES marketplace_orders(id),
  shop_id uuid NOT NULL REFERENCES shops(id),
  provider_id uuid NOT NULL REFERENCES marketplace_providers(id),
  opened_by uuid NOT NULL REFERENCES users(id),
  reason text NOT NULL,
  claim_amount_minor bigint NOT NULL,
  status text NOT NULL DEFAULT 'open',
  assigned_admin_id uuid REFERENCES users(id),
  resolution text,
  resolution_action text,
  resolved_amount_minor bigint,
  resolved_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_disputes_order_idx ON marketplace_disputes (order_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_disputes_status_idx ON marketplace_disputes (status, created_at);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS marketplace_dispute_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispute_id uuid NOT NULL REFERENCES marketplace_disputes(id),
  actor_user_id uuid NOT NULL REFERENCES users(id),
  kind text NOT NULL,
  body text NOT NULL,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS marketplace_dispute_events_dispute_idx ON marketplace_dispute_events (dispute_id, created_at);
