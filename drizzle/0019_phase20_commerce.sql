-- Phase 20: commerce OS. Additive and non-destructive: no existing column,
-- constraint or row changes. Commerce tables never hold a customer balance:
-- money that a customer owes stays in ledger_transactions (posted only by the
-- ledger service) and cash takings stay in cash_sales (recorded only by the
-- cash-sale service). Quantities are integer thousandths of the product unit
-- ("milli"): 1 piece = 1000, 1.5 kg = 1500.

-- Composite targets so every commerce row is bound to one organization at the database level.
CREATE UNIQUE INDEX "shops_id_merchant_uq" ON "shops" USING btree ("id","merchant_id");--> statement-breakpoint

-- ---------------------------------------------------------------- activation (explicit, reversible, audited; deactivation keeps data)
CREATE TABLE "commerce_activations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"feature" text NOT NULL,
	"status" text NOT NULL,
	"changed_by" uuid NOT NULL REFERENCES "users"("id"),
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commerce_activations_feature_chk" CHECK ("feature" in ('pos','inventory','procurement','crm','cash','orders','automation')),
	CONSTRAINT "commerce_activations_status_chk" CHECK ("status" in ('active','inactive'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_activations_uq" ON "commerce_activations" USING btree ("merchant_id","feature");--> statement-breakpoint

-- Organization / shop configuration overrides (platform defaults live in platform_settings).
CREATE TABLE "commerce_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"shop_id" uuid REFERENCES "shops"("id"),
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" uuid NOT NULL REFERENCES "users"("id"),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_settings_uq" ON "commerce_settings" USING btree ("merchant_id", coalesce("shop_id", '00000000-0000-0000-0000-000000000000'::uuid), "key");--> statement-breakpoint

-- ---------------------------------------------------------------- catalog (organization scope)
CREATE TABLE "product_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_categories_status_chk" CHECK ("status" in ('active','archived')),
	CONSTRAINT "product_categories_name_chk" CHECK (char_length("name") between 1 and 60)
);--> statement-breakpoint
CREATE UNIQUE INDEX "product_categories_name_uq" ON "product_categories" USING btree ("merchant_id", lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "product_categories_id_merchant_uq" ON "product_categories" USING btree ("id","merchant_id");--> statement-breakpoint

CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"sku" text NOT NULL,
	"barcode" text,
	"name" text NOT NULL,
	"name_search" text DEFAULT '' NOT NULL,
	"description" text,
	"category_id" uuid,
	"unit" text DEFAULT 'piece' NOT NULL,
	"tax_rate_bp" integer DEFAULT 0 NOT NULL,
	"cost_minor" bigint,
	"track_stock" boolean DEFAULT true NOT NULL,
	"low_stock_milli" bigint,
	"overstock_milli" bigint,
	"status" text DEFAULT 'active' NOT NULL,
	"variant_of" uuid REFERENCES "products"("id"),
	"variant_label" text,
	"image_url" text,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_category_fk" FOREIGN KEY ("category_id","merchant_id") REFERENCES "product_categories"("id","merchant_id"),
	CONSTRAINT "products_unit_chk" CHECK ("unit" in ('piece','pack','box','kg','g','l','ml','m')),
	CONSTRAINT "products_status_chk" CHECK ("status" in ('active','archived')),
	CONSTRAINT "products_tax_chk" CHECK ("tax_rate_bp" between 0 and 10000),
	CONSTRAINT "products_cost_chk" CHECK ("cost_minor" is null or "cost_minor" >= 0),
	CONSTRAINT "products_sku_chk" CHECK ("sku" ~ '^[A-Za-z0-9._-]{1,40}$'),
	CONSTRAINT "products_barcode_chk" CHECK ("barcode" is null or "barcode" ~ '^[0-9A-Za-z-]{4,32}$'),
	CONSTRAINT "products_name_chk" CHECK (char_length("name") between 1 and 120),
	CONSTRAINT "products_image_chk" CHECK ("image_url" is null or "image_url" ~ '^https://'),
	CONSTRAINT "products_thresholds_chk" CHECK (("low_stock_milli" is null or "low_stock_milli" >= 0) and ("overstock_milli" is null or "overstock_milli" > 0))
);--> statement-breakpoint
CREATE UNIQUE INDEX "products_sku_uq" ON "products" USING btree ("merchant_id", lower("sku"));--> statement-breakpoint
CREATE UNIQUE INDEX "products_barcode_uq" ON "products" USING btree ("merchant_id","barcode") WHERE "barcode" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "products_id_merchant_uq" ON "products" USING btree ("id","merchant_id");--> statement-breakpoint
CREATE INDEX "products_name_search_idx" ON "products" USING btree ("merchant_id","name_search");--> statement-breakpoint
CREATE INDEX "products_category_idx" ON "products" USING btree ("merchant_id","category_id");--> statement-breakpoint

-- Versioned prices: insert-only. A new price is a new row; history is never rewritten.
-- shop_id null = organization price. Resolution: shop promo > shop regular > org promo > org regular.
CREATE TABLE "product_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"product_id" uuid NOT NULL,
	"shop_id" uuid,
	"kind" text DEFAULT 'regular' NOT NULL,
	"price_minor" bigint NOT NULL,
	"currency" text DEFAULT 'MAD' NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_to" timestamp with time zone,
	"reason" text,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_prices_product_fk" FOREIGN KEY ("product_id","merchant_id") REFERENCES "products"("id","merchant_id"),
	CONSTRAINT "product_prices_shop_fk" FOREIGN KEY ("shop_id","merchant_id") REFERENCES "shops"("id","merchant_id"),
	CONSTRAINT "product_prices_kind_chk" CHECK ("kind" in ('regular','promo')),
	CONSTRAINT "product_prices_amount_chk" CHECK ("price_minor" > 0 and "price_minor" <= 100000000),
	CONSTRAINT "product_prices_currency_chk" CHECK ("currency" = 'MAD'),
	CONSTRAINT "product_prices_window_chk" CHECK ("effective_to" is null or "effective_to" > "effective_from"),
	CONSTRAINT "product_prices_promo_end_chk" CHECK ("kind" <> 'promo' or "effective_to" is not null)
);--> statement-breakpoint
CREATE INDEX "product_prices_lookup_idx" ON "product_prices" USING btree ("product_id","shop_id","kind","effective_from");--> statement-breakpoint
CREATE TRIGGER product_prices_immutable BEFORE UPDATE OR DELETE ON "product_prices" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

-- Promotions: evaluated on the server only; the client sends an id, never a value.
CREATE TABLE "promotions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"shop_id" uuid,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"percent_bp" integer,
	"amount_minor" bigint,
	"product_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"min_subtotal_minor" bigint DEFAULT 0 NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"usage_limit" integer,
	"uses" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promotions_shop_fk" FOREIGN KEY ("shop_id","merchant_id") REFERENCES "shops"("id","merchant_id"),
	CONSTRAINT "promotions_kind_chk" CHECK ("kind" in ('percent_cart','amount_cart','percent_product')),
	CONSTRAINT "promotions_value_chk" CHECK (("kind" in ('percent_cart','percent_product') and "percent_bp" between 1 and 9000 and "amount_minor" is null) or ("kind" = 'amount_cart' and "amount_minor" > 0 and "percent_bp" is null)),
	CONSTRAINT "promotions_window_chk" CHECK ("ends_at" > "starts_at"),
	CONSTRAINT "promotions_uses_chk" CHECK ("uses" >= 0 and ("usage_limit" is null or "uses" <= "usage_limit")),
	CONSTRAINT "promotions_status_chk" CHECK ("status" in ('active','ended'))
);--> statement-breakpoint
CREATE INDEX "promotions_merchant_idx" ON "promotions" USING btree ("merchant_id","status","ends_at");--> statement-breakpoint

-- ---------------------------------------------------------------- inventory
CREATE TABLE "stock_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"shop_id" uuid NOT NULL,
	"kind" text DEFAULT 'shop' NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_locations_shop_fk" FOREIGN KEY ("shop_id","merchant_id") REFERENCES "shops"("id","merchant_id"),
	CONSTRAINT "stock_locations_kind_chk" CHECK ("kind" in ('shop','warehouse')),
	CONSTRAINT "stock_locations_status_chk" CHECK ("status" in ('active','archived'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "stock_locations_shop_floor_uq" ON "stock_locations" USING btree ("shop_id") WHERE "kind" = 'shop';--> statement-breakpoint
CREATE UNIQUE INDEX "stock_locations_id_merchant_uq" ON "stock_locations" USING btree ("id","merchant_id");--> statement-breakpoint

-- The authoritative stock history. Insert-only. Sign is fixed by the type.
CREATE TABLE "inventory_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"location_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"type" text NOT NULL,
	"qty_milli" bigint NOT NULL,
	"unit_cost_minor" bigint,
	"source_type" text NOT NULL,
	"source_id" uuid,
	"operation_id" text NOT NULL,
	"reason" text,
	"actor_user_id" uuid NOT NULL REFERENCES "users"("id"),
	"device_id" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_movements_location_fk" FOREIGN KEY ("location_id","merchant_id") REFERENCES "stock_locations"("id","merchant_id"),
	CONSTRAINT "inventory_movements_product_fk" FOREIGN KEY ("product_id","merchant_id") REFERENCES "products"("id","merchant_id"),
	CONSTRAINT "inventory_movements_type_chk" CHECK ("type" in ('PURCHASE','SALE','RETURN','TRANSFER_IN','TRANSFER_OUT','ADJUSTMENT','DAMAGE','LOSS','OPENING_BALANCE')),
	CONSTRAINT "inventory_movements_sign_chk" CHECK (
		("type" in ('PURCHASE','RETURN','TRANSFER_IN','OPENING_BALANCE') and "qty_milli" > 0)
		or ("type" in ('SALE','TRANSFER_OUT','DAMAGE','LOSS') and "qty_milli" < 0)
		or ("type" = 'ADJUSTMENT' and "qty_milli" <> 0)),
	CONSTRAINT "inventory_movements_source_chk" CHECK ("source_type" in ('sale','sale_return','purchase_receipt','transfer','stock_count','manual','import','order')),
	CONSTRAINT "inventory_movements_cost_chk" CHECK ("unit_cost_minor" is null or "unit_cost_minor" >= 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_movements_op_uq" ON "inventory_movements" USING btree ("location_id","operation_id");--> statement-breakpoint
CREATE INDEX "inventory_movements_stock_idx" ON "inventory_movements" USING btree ("location_id","product_id","created_at");--> statement-breakpoint
CREATE INDEX "inventory_movements_source_idx" ON "inventory_movements" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX "inventory_movements_merchant_created_idx" ON "inventory_movements" USING btree ("merchant_id","created_at");--> statement-breakpoint
CREATE TRIGGER inventory_movements_immutable BEFORE UPDATE OR DELETE ON "inventory_movements" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

-- Materialized current stock. on_hand is written ONLY by the movement trigger below.
CREATE TABLE "stock_levels" (
	"location_id" uuid NOT NULL REFERENCES "stock_locations"("id"),
	"product_id" uuid NOT NULL REFERENCES "products"("id"),
	"on_hand_milli" bigint DEFAULT 0 NOT NULL,
	"reserved_milli" bigint DEFAULT 0 NOT NULL,
	"last_movement_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_levels_pk" PRIMARY KEY ("location_id","product_id"),
	CONSTRAINT "stock_levels_reserved_chk" CHECK ("reserved_milli" >= 0)
);--> statement-breakpoint

CREATE FUNCTION kredi_apply_inventory_movement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "stock_levels" ("location_id","product_id","on_hand_milli","reserved_milli","last_movement_id","updated_at")
  VALUES (NEW."location_id", NEW."product_id", NEW."qty_milli", 0, NEW."id", now())
  ON CONFLICT ("location_id","product_id") DO UPDATE
    SET "on_hand_milli" = "stock_levels"."on_hand_milli" + EXCLUDED."on_hand_milli",
        "last_movement_id" = EXCLUDED."last_movement_id",
        "updated_at" = now();
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER inventory_movements_apply AFTER INSERT ON "inventory_movements" FOR EACH ROW EXECUTE FUNCTION kredi_apply_inventory_movement();--> statement-breakpoint

-- Nobody writes on_hand directly: only the movement trigger (nested, depth >= 2) may.
CREATE FUNCTION kredi_guard_stock_level() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'stock_levels rows are never deleted' USING ERRCODE = 'P0001';
    ELSIF TG_OP = 'INSERT' AND NEW."on_hand_milli" <> 0 THEN
      RAISE EXCEPTION 'on_hand changes only through inventory_movements' USING ERRCODE = 'P0001';
    ELSIF TG_OP = 'UPDATE' AND (NEW."on_hand_milli" IS DISTINCT FROM OLD."on_hand_milli" OR NEW."location_id" <> OLD."location_id" OR NEW."product_id" <> OLD."product_id") THEN
      RAISE EXCEPTION 'on_hand changes only through inventory_movements' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER stock_levels_guard BEFORE INSERT OR UPDATE OR DELETE ON "stock_levels" FOR EACH ROW EXECUTE FUNCTION kredi_guard_stock_level();--> statement-breakpoint

CREATE TABLE "stock_counts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"location_id" uuid NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"approval_required" boolean DEFAULT false NOT NULL,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"submitted_by" uuid REFERENCES "users"("id"),
	"reviewed_by" uuid REFERENCES "users"("id"),
	"review_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"reviewed_at" timestamp with time zone,
	CONSTRAINT "stock_counts_location_fk" FOREIGN KEY ("location_id","merchant_id") REFERENCES "stock_locations"("id","merchant_id"),
	CONSTRAINT "stock_counts_status_chk" CHECK ("status" in ('open','submitted','approved','rejected','cancelled'))
);--> statement-breakpoint
CREATE INDEX "stock_counts_location_idx" ON "stock_counts" USING btree ("location_id","created_at");--> statement-breakpoint

CREATE TABLE "stock_count_lines" (
	"count_id" uuid NOT NULL REFERENCES "stock_counts"("id"),
	"product_id" uuid NOT NULL REFERENCES "products"("id"),
	"counted_milli" bigint NOT NULL,
	"expected_milli" bigint,
	"difference_milli" bigint,
	"reason" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_count_lines_pk" PRIMARY KEY ("count_id","product_id"),
	CONSTRAINT "stock_count_lines_counted_chk" CHECK ("counted_milli" >= 0)
);--> statement-breakpoint

CREATE TABLE "stock_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"from_location_id" uuid NOT NULL,
	"to_location_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"discrepancy" boolean DEFAULT false NOT NULL,
	"note" text,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"sent_by" uuid REFERENCES "users"("id"),
	"received_by" uuid REFERENCES "users"("id"),
	"cancelled_by" uuid REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"received_at" timestamp with time zone,
	CONSTRAINT "stock_transfers_from_fk" FOREIGN KEY ("from_location_id","merchant_id") REFERENCES "stock_locations"("id","merchant_id"),
	CONSTRAINT "stock_transfers_to_fk" FOREIGN KEY ("to_location_id","merchant_id") REFERENCES "stock_locations"("id","merchant_id"),
	CONSTRAINT "stock_transfers_distinct_chk" CHECK ("from_location_id" <> "to_location_id"),
	CONSTRAINT "stock_transfers_status_chk" CHECK ("status" in ('draft','sent','received','cancelled'))
);--> statement-breakpoint
CREATE INDEX "stock_transfers_from_idx" ON "stock_transfers" USING btree ("from_location_id","status");--> statement-breakpoint
CREATE INDEX "stock_transfers_to_idx" ON "stock_transfers" USING btree ("to_location_id","status");--> statement-breakpoint

CREATE TABLE "stock_transfer_lines" (
	"transfer_id" uuid NOT NULL REFERENCES "stock_transfers"("id"),
	"product_id" uuid NOT NULL REFERENCES "products"("id"),
	"qty_sent_milli" bigint NOT NULL,
	"qty_received_milli" bigint,
	CONSTRAINT "stock_transfer_lines_pk" PRIMARY KEY ("transfer_id","product_id"),
	CONSTRAINT "stock_transfer_lines_qty_chk" CHECK ("qty_sent_milli" > 0 and ("qty_received_milli" is null or "qty_received_milli" >= 0))
);--> statement-breakpoint

-- ---------------------------------------------------------------- cash management
CREATE TABLE "cash_registers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL REFERENCES "shops"("id"),
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_registers_status_chk" CHECK ("status" in ('active','archived'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "cash_registers_name_uq" ON "cash_registers" USING btree ("shop_id", lower("name"));--> statement-breakpoint

CREATE TABLE "cash_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL REFERENCES "shops"("id"),
	"register_id" uuid NOT NULL REFERENCES "cash_registers"("id"),
	"status" text DEFAULT 'open' NOT NULL,
	"opened_by" uuid NOT NULL REFERENCES "users"("id"),
	"opening_float_minor" bigint NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_by" uuid REFERENCES "users"("id"),
	"closed_at" timestamp with time zone,
	"counted_minor" bigint,
	"expected_minor" bigint,
	"variance_minor" bigint,
	"review_status" text DEFAULT 'none' NOT NULL,
	"reviewed_by" uuid REFERENCES "users"("id"),
	"review_note" text,
	"reviewed_at" timestamp with time zone,
	CONSTRAINT "cash_sessions_status_chk" CHECK ("status" in ('open','closed')),
	CONSTRAINT "cash_sessions_float_chk" CHECK ("opening_float_minor" >= 0),
	CONSTRAINT "cash_sessions_close_chk" CHECK (("status" = 'open') = ("closed_at" is null)),
	CONSTRAINT "cash_sessions_variance_chk" CHECK ("status" = 'open' or ("counted_minor" >= 0 and "variance_minor" = "counted_minor" - "expected_minor")),
	CONSTRAINT "cash_sessions_review_chk" CHECK ("review_status" in ('none','required','reviewed'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "cash_sessions_one_open_uq" ON "cash_sessions" USING btree ("register_id") WHERE "status" = 'open';--> statement-breakpoint
CREATE INDEX "cash_sessions_shop_idx" ON "cash_sessions" USING btree ("shop_id","opened_at");--> statement-breakpoint

CREATE TABLE "cash_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL REFERENCES "cash_sessions"("id"),
	"shop_id" uuid NOT NULL REFERENCES "shops"("id"),
	"type" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"sale_id" uuid,
	"return_id" uuid,
	"reason" text,
	"operation_id" text NOT NULL,
	"actor_user_id" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_movements_type_chk" CHECK ("type" in ('sale','refund','add','remove')),
	CONSTRAINT "cash_movements_amount_chk" CHECK ("amount_minor" > 0),
	CONSTRAINT "cash_movements_reason_chk" CHECK ("type" in ('sale','refund') or char_length(coalesce("reason", '')) >= 3)
);--> statement-breakpoint
CREATE UNIQUE INDEX "cash_movements_op_uq" ON "cash_movements" USING btree ("session_id","operation_id");--> statement-breakpoint
CREATE TRIGGER cash_movements_immutable BEFORE UPDATE OR DELETE ON "cash_movements" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------- sales
CREATE TABLE "sales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"shop_id" uuid NOT NULL,
	"account_id" uuid,
	"status" text NOT NULL,
	"receipt_number" text NOT NULL,
	"subtotal_minor" bigint DEFAULT 0 NOT NULL,
	"discount_minor" bigint DEFAULT 0 NOT NULL,
	"tax_minor" bigint DEFAULT 0 NOT NULL,
	"total_minor" bigint DEFAULT 0 NOT NULL,
	"cash_minor" bigint DEFAULT 0 NOT NULL,
	"credit_minor" bigint DEFAULT 0 NOT NULL,
	"returned_minor" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'MAD' NOT NULL,
	"channel" text DEFAULT 'pos' NOT NULL,
	"source" text DEFAULT 'merchant_app' NOT NULL,
	"client_operation_id" text NOT NULL,
	"payload_hash" text NOT NULL,
	"promotion_id" uuid REFERENCES "promotions"("id"),
	"cash_session_id" uuid REFERENCES "cash_sessions"("id"),
	"order_id" uuid,
	"credit_transaction_id" uuid REFERENCES "ledger_transactions"("id"),
	"location_id" uuid REFERENCES "stock_locations"("id"),
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"device_id" text,
	"client_recorded_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_shop_fk" FOREIGN KEY ("shop_id","merchant_id") REFERENCES "shops"("id","merchant_id"),
	CONSTRAINT "sales_account_fk" FOREIGN KEY ("account_id","shop_id") REFERENCES "customer_accounts"("id","shop_id"),
	CONSTRAINT "sales_status_chk" CHECK ("status" in ('draft','confirmed','completed','cancelled','returned','partially_returned')),
	CONSTRAINT "sales_channel_chk" CHECK ("channel" in ('pos','order')),
	CONSTRAINT "sales_source_chk" CHECK ("source" in ('merchant_app','offline_sync')),
	CONSTRAINT "sales_currency_chk" CHECK ("currency" = 'MAD'),
	CONSTRAINT "sales_amounts_chk" CHECK ("subtotal_minor" >= 0 and "discount_minor" >= 0 and "tax_minor" >= 0 and "cash_minor" >= 0 and "credit_minor" >= 0 and "returned_minor" >= 0),
	CONSTRAINT "sales_total_chk" CHECK ("total_minor" = "subtotal_minor" - "discount_minor" and "total_minor" >= 0),
	CONSTRAINT "sales_tender_chk" CHECK ("status" in ('draft','confirmed','cancelled') or "cash_minor" + "credit_minor" = "total_minor"),
	CONSTRAINT "sales_credit_account_chk" CHECK ("credit_minor" = 0 or "account_id" is not null),
	CONSTRAINT "sales_returned_chk" CHECK ("returned_minor" <= "total_minor")
);--> statement-breakpoint
CREATE UNIQUE INDEX "sales_shop_op_uq" ON "sales" USING btree ("shop_id","client_operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_receipt_uq" ON "sales" USING btree ("receipt_number");--> statement-breakpoint
CREATE INDEX "sales_shop_created_idx" ON "sales" USING btree ("shop_id","created_at");--> statement-breakpoint
CREATE INDEX "sales_account_idx" ON "sales" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "sales_merchant_created_idx" ON "sales" USING btree ("merchant_id","created_at");--> statement-breakpoint
-- A sale never disappears: cancelled and returned sales stay, with their history.
CREATE TRIGGER sales_no_delete BEFORE DELETE ON "sales" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

CREATE TABLE "sale_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sale_id" uuid NOT NULL REFERENCES "sales"("id"),
	"line_no" integer NOT NULL,
	"product_id" uuid REFERENCES "products"("id"),
	"name" text NOT NULL,
	"sku" text,
	"unit" text NOT NULL,
	"qty_milli" bigint NOT NULL,
	"unit_price_minor" bigint NOT NULL,
	"price_id" uuid REFERENCES "product_prices"("id"),
	"price_source" text NOT NULL,
	"discount_minor" bigint DEFAULT 0 NOT NULL,
	"discount_source" text,
	"tax_rate_bp" integer DEFAULT 0 NOT NULL,
	"tax_minor" bigint DEFAULT 0 NOT NULL,
	"gross_minor" bigint NOT NULL,
	"line_total_minor" bigint NOT NULL,
	"returned_qty_milli" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "sale_lines_qty_chk" CHECK ("qty_milli" > 0 and "returned_qty_milli" between 0 and "qty_milli"),
	CONSTRAINT "sale_lines_price_chk" CHECK ("unit_price_minor" >= 0 and "discount_minor" >= 0 and "tax_minor" >= 0 and "gross_minor" >= 0),
	CONSTRAINT "sale_lines_total_chk" CHECK ("line_total_minor" = "gross_minor" - "discount_minor" and "line_total_minor" >= 0),
	CONSTRAINT "sale_lines_price_source_chk" CHECK ("price_source" in ('catalog','manual','open_item','device_offline')),
	CONSTRAINT "sale_lines_discount_source_chk" CHECK ("discount_source" is null or "discount_source" in ('manual','promotion')),
	CONSTRAINT "sale_lines_catalog_chk" CHECK ("price_source" <> 'catalog' or "price_id" is not null)
);--> statement-breakpoint
CREATE UNIQUE INDEX "sale_lines_no_uq" ON "sale_lines" USING btree ("sale_id","line_no");--> statement-breakpoint
CREATE INDEX "sale_lines_product_idx" ON "sale_lines" USING btree ("product_id");--> statement-breakpoint

-- What was sold never changes; only the returned quantity grows.
CREATE FUNCTION kredi_guard_sale_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'sale lines are never deleted' USING ERRCODE = 'P0001'; END IF;
  IF (to_jsonb(NEW) - 'returned_qty_milli') IS DISTINCT FROM (to_jsonb(OLD) - 'returned_qty_milli') OR NEW."returned_qty_milli" < OLD."returned_qty_milli" THEN
    RAISE EXCEPTION 'only returned_qty_milli may grow on a sale line' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER sale_lines_guard BEFORE UPDATE OR DELETE ON "sale_lines" FOR EACH ROW EXECUTE FUNCTION kredi_guard_sale_line();--> statement-breakpoint

-- How the sale was settled. Each tender points at the financial record that the financial service wrote.
CREATE TABLE "sale_tenders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sale_id" uuid NOT NULL REFERENCES "sales"("id"),
	"method" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"ledger_transaction_id" uuid REFERENCES "ledger_transactions"("id"),
	"cash_sale_id" uuid REFERENCES "cash_sales"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sale_tenders_method_chk" CHECK ("method" in ('cash','credit')),
	CONSTRAINT "sale_tenders_amount_chk" CHECK ("amount_minor" > 0),
	CONSTRAINT "sale_tenders_link_chk" CHECK (("method" = 'credit') = ("ledger_transaction_id" is not null) and ("method" = 'cash') = ("cash_sale_id" is not null))
);--> statement-breakpoint
CREATE UNIQUE INDEX "sale_tenders_method_uq" ON "sale_tenders" USING btree ("sale_id","method");--> statement-breakpoint
CREATE UNIQUE INDEX "sale_tenders_ledger_uq" ON "sale_tenders" USING btree ("ledger_transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sale_tenders_cash_uq" ON "sale_tenders" USING btree ("cash_sale_id");--> statement-breakpoint
CREATE TRIGGER sale_tenders_immutable BEFORE UPDATE OR DELETE ON "sale_tenders" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

CREATE TABLE "sale_status_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sale_id" uuid NOT NULL REFERENCES "sales"("id"),
	"from_status" text,
	"to_status" text NOT NULL,
	"actor_user_id" uuid NOT NULL REFERENCES "users"("id"),
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "sale_status_events_sale_idx" ON "sale_status_events" USING btree ("sale_id","created_at");--> statement-breakpoint
CREATE TRIGGER sale_status_events_immutable BEFORE UPDATE OR DELETE ON "sale_status_events" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

CREATE TABLE "sale_returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sale_id" uuid NOT NULL REFERENCES "sales"("id"),
	"shop_id" uuid NOT NULL REFERENCES "shops"("id"),
	"client_operation_id" text NOT NULL,
	"reason" text NOT NULL,
	"restock" boolean NOT NULL,
	"total_minor" bigint NOT NULL,
	"credit_reduced_minor" bigint DEFAULT 0 NOT NULL,
	"cash_refunded_minor" bigint DEFAULT 0 NOT NULL,
	"ledger_reversal_id" uuid REFERENCES "ledger_transactions"("id"),
	"ledger_replacement_id" uuid REFERENCES "ledger_transactions"("id"),
	"cash_session_id" uuid REFERENCES "cash_sessions"("id"),
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sale_returns_reason_chk" CHECK ("reason" in ('damaged','wrong_item','customer_changed_mind','expired','other')),
	CONSTRAINT "sale_returns_split_chk" CHECK ("total_minor" > 0 and "credit_reduced_minor" >= 0 and "cash_refunded_minor" >= 0 and "credit_reduced_minor" + "cash_refunded_minor" = "total_minor"),
	CONSTRAINT "sale_returns_ledger_chk" CHECK (("credit_reduced_minor" > 0) = ("ledger_reversal_id" is not null))
);--> statement-breakpoint
CREATE UNIQUE INDEX "sale_returns_op_uq" ON "sale_returns" USING btree ("shop_id","client_operation_id");--> statement-breakpoint
CREATE INDEX "sale_returns_sale_idx" ON "sale_returns" USING btree ("sale_id");--> statement-breakpoint
CREATE TRIGGER sale_returns_immutable BEFORE UPDATE OR DELETE ON "sale_returns" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

CREATE TABLE "sale_return_lines" (
	"return_id" uuid NOT NULL REFERENCES "sale_returns"("id"),
	"sale_line_id" uuid NOT NULL REFERENCES "sale_lines"("id"),
	"qty_milli" bigint NOT NULL,
	"amount_minor" bigint NOT NULL,
	CONSTRAINT "sale_return_lines_pk" PRIMARY KEY ("return_id","sale_line_id"),
	CONSTRAINT "sale_return_lines_chk" CHECK ("qty_milli" > 0 and "amount_minor" >= 0)
);--> statement-breakpoint
CREATE TRIGGER sale_return_lines_immutable BEFORE UPDATE OR DELETE ON "sale_return_lines" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------- orders (channel-agnostic; fulfilment produces a sale)
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"shop_id" uuid NOT NULL,
	"account_id" uuid,
	"channel" text NOT NULL,
	"status" text NOT NULL,
	"number" text NOT NULL,
	"note" text,
	"client_operation_id" text NOT NULL,
	"sale_id" uuid REFERENCES "sales"("id"),
	"placed_at" timestamp with time zone,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_shop_fk" FOREIGN KEY ("shop_id","merchant_id") REFERENCES "shops"("id","merchant_id"),
	CONSTRAINT "orders_account_fk" FOREIGN KEY ("account_id","shop_id") REFERENCES "customer_accounts"("id","shop_id"),
	CONSTRAINT "orders_channel_chk" CHECK ("channel" in ('in_store','online','qr','partner','delivery')),
	CONSTRAINT "orders_status_chk" CHECK ("status" in ('draft','placed','confirmed','preparing','ready','fulfilled','cancelled','returned')),
	CONSTRAINT "orders_fulfilled_chk" CHECK ("status" not in ('fulfilled','returned') or "sale_id" is not null)
);--> statement-breakpoint
CREATE UNIQUE INDEX "orders_shop_op_uq" ON "orders" USING btree ("shop_id","client_operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_number_uq" ON "orders" USING btree ("number");--> statement-breakpoint
CREATE INDEX "orders_shop_status_idx" ON "orders" USING btree ("shop_id","status","created_at");--> statement-breakpoint
CREATE TRIGGER orders_no_delete BEFORE DELETE ON "orders" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_order_fk" FOREIGN KEY ("order_id") REFERENCES "orders"("id");--> statement-breakpoint

CREATE TABLE "order_lines" (
	"order_id" uuid NOT NULL REFERENCES "orders"("id"),
	"product_id" uuid NOT NULL REFERENCES "products"("id"),
	"qty_milli" bigint NOT NULL,
	CONSTRAINT "order_lines_pk" PRIMARY KEY ("order_id","product_id"),
	CONSTRAINT "order_lines_qty_chk" CHECK ("qty_milli" > 0)
);--> statement-breakpoint

CREATE TABLE "order_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL REFERENCES "orders"("id"),
	"from_status" text,
	"to_status" text NOT NULL,
	"actor_user_id" uuid NOT NULL REFERENCES "users"("id"),
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "order_events_order_idx" ON "order_events" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE TRIGGER order_events_immutable BEFORE UPDATE OR DELETE ON "order_events" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------- suppliers and procurement (supplier money is never customer credit)
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"name" text NOT NULL,
	"name_search" text DEFAULT '' NOT NULL,
	"reference" text,
	"contact_name" text,
	"phone" text,
	"email" text,
	"lead_time_days" integer,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppliers_status_chk" CHECK ("status" in ('active','archived')),
	CONSTRAINT "suppliers_name_chk" CHECK (char_length("name") between 1 and 120),
	CONSTRAINT "suppliers_lead_chk" CHECK ("lead_time_days" is null or "lead_time_days" between 0 and 365)
);--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_name_uq" ON "suppliers" USING btree ("merchant_id", lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_id_merchant_uq" ON "suppliers" USING btree ("id","merchant_id");--> statement-breakpoint
CREATE INDEX "suppliers_search_idx" ON "suppliers" USING btree ("merchant_id","name_search");--> statement-breakpoint

CREATE TABLE "supplier_products" (
	"supplier_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"supplier_sku" text,
	"cost_minor" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_products_pk" PRIMARY KEY ("supplier_id","product_id"),
	CONSTRAINT "supplier_products_supplier_fk" FOREIGN KEY ("supplier_id","merchant_id") REFERENCES "suppliers"("id","merchant_id"),
	CONSTRAINT "supplier_products_product_fk" FOREIGN KEY ("product_id","merchant_id") REFERENCES "products"("id","merchant_id"),
	CONSTRAINT "supplier_products_cost_chk" CHECK ("cost_minor" is null or "cost_minor" >= 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_products_sku_uq" ON "supplier_products" USING btree ("supplier_id","supplier_sku") WHERE "supplier_sku" is not null;--> statement-breakpoint

CREATE TABLE "purchase_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"shop_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"number" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"total_minor" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'MAD' NOT NULL,
	"approval_required" boolean DEFAULT false NOT NULL,
	"payment_status" text DEFAULT 'unpaid' NOT NULL,
	"expected_at" timestamp with time zone,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"submitted_by" uuid REFERENCES "users"("id"),
	"approved_by" uuid REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_orders_shop_fk" FOREIGN KEY ("shop_id","merchant_id") REFERENCES "shops"("id","merchant_id"),
	CONSTRAINT "purchase_orders_location_fk" FOREIGN KEY ("location_id","merchant_id") REFERENCES "stock_locations"("id","merchant_id"),
	CONSTRAINT "purchase_orders_supplier_fk" FOREIGN KEY ("supplier_id","merchant_id") REFERENCES "suppliers"("id","merchant_id"),
	CONSTRAINT "purchase_orders_status_chk" CHECK ("status" in ('draft','submitted','approved','ordered','partially_received','received','cancelled')),
	CONSTRAINT "purchase_orders_payment_chk" CHECK ("payment_status" in ('unpaid','partial','paid')),
	CONSTRAINT "purchase_orders_total_chk" CHECK ("total_minor" >= 0),
	CONSTRAINT "purchase_orders_currency_chk" CHECK ("currency" = 'MAD'),
	CONSTRAINT "purchase_orders_approver_chk" CHECK ("approved_by" is null or not "approval_required" or "approved_by" <> "created_by")
);--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_orders_number_uq" ON "purchase_orders" USING btree ("merchant_id","number");--> statement-breakpoint
CREATE INDEX "purchase_orders_shop_idx" ON "purchase_orders" USING btree ("shop_id","status","created_at");--> statement-breakpoint
CREATE TRIGGER purchase_orders_no_delete BEFORE DELETE ON "purchase_orders" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

CREATE TABLE "purchase_order_lines" (
	"po_id" uuid NOT NULL REFERENCES "purchase_orders"("id"),
	"product_id" uuid NOT NULL REFERENCES "products"("id"),
	"qty_ordered_milli" bigint NOT NULL,
	"unit_cost_minor" bigint NOT NULL,
	"qty_received_milli" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "purchase_order_lines_pk" PRIMARY KEY ("po_id","product_id"),
	CONSTRAINT "purchase_order_lines_chk" CHECK ("qty_ordered_milli" > 0 and "unit_cost_minor" >= 0 and "qty_received_milli" >= 0)
);--> statement-breakpoint

CREATE TABLE "purchase_order_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"po_id" uuid NOT NULL REFERENCES "purchase_orders"("id"),
	"from_status" text,
	"to_status" text NOT NULL,
	"actor_user_id" uuid NOT NULL REFERENCES "users"("id"),
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "purchase_order_events_po_idx" ON "purchase_order_events" USING btree ("po_id","created_at");--> statement-breakpoint
CREATE TRIGGER purchase_order_events_immutable BEFORE UPDATE OR DELETE ON "purchase_order_events" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

CREATE TABLE "purchase_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"po_id" uuid NOT NULL REFERENCES "purchase_orders"("id"),
	"operation_id" text NOT NULL,
	"lines" jsonb NOT NULL,
	"discrepancies" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"received_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_receipts_op_uq" ON "purchase_receipts" USING btree ("po_id","operation_id");--> statement-breakpoint
CREATE TRIGGER purchase_receipts_immutable BEFORE UPDATE OR DELETE ON "purchase_receipts" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------- merchant CRM extensions (never a credit blacklist)
CREATE TABLE "customer_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"tag" text NOT NULL,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_tags_account_fk" FOREIGN KEY ("account_id","shop_id") REFERENCES "customer_accounts"("id","shop_id"),
	CONSTRAINT "customer_tags_tag_chk" CHECK (char_length("tag") between 1 and 24)
);--> statement-breakpoint
CREATE UNIQUE INDEX "customer_tags_uq" ON "customer_tags" USING btree ("account_id","tag");--> statement-breakpoint
CREATE INDEX "customer_tags_shop_idx" ON "customer_tags" USING btree ("shop_id","tag");--> statement-breakpoint

CREATE TABLE "customer_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"category" text NOT NULL,
	"body" text NOT NULL,
	"visibility" text DEFAULT 'staff' NOT NULL,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_by" uuid REFERENCES "users"("id"),
	"deleted_at" timestamp with time zone,
	CONSTRAINT "customer_notes_account_fk" FOREIGN KEY ("account_id","shop_id") REFERENCES "customer_accounts"("id","shop_id"),
	CONSTRAINT "customer_notes_category_chk" CHECK ("category" in ('preference','service','delivery','general')),
	CONSTRAINT "customer_notes_visibility_chk" CHECK ("visibility" in ('staff','managers')),
	CONSTRAINT "customer_notes_body_chk" CHECK (char_length("body") between 1 and 500)
);--> statement-breakpoint
CREATE INDEX "customer_notes_account_idx" ON "customer_notes" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE TRIGGER customer_notes_no_delete BEFORE DELETE ON "customer_notes" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------- automation (closed catalogue of triggers and actions)
CREATE TABLE "automations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"shop_id" uuid NOT NULL,
	"name" text NOT NULL,
	"trigger" text NOT NULL,
	"conditions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"action" text NOT NULL,
	"action_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"owner_user_id" uuid NOT NULL REFERENCES "users"("id"),
	"max_runs_per_hour" integer DEFAULT 20 NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automations_shop_fk" FOREIGN KEY ("shop_id","merchant_id") REFERENCES "shops"("id","merchant_id"),
	CONSTRAINT "automations_trigger_chk" CHECK ("trigger" in ('low_stock','sale_completed','purchase_received','new_customer','payment_completed','large_outstanding_balance','customer_inactive')),
	CONSTRAINT "automations_action_chk" CHECK ("action" in ('create_task','request_approval','recommend_reorder','notify_team')),
	CONSTRAINT "automations_status_chk" CHECK ("status" in ('active','paused','disabled','failed')),
	CONSTRAINT "automations_rate_chk" CHECK ("max_runs_per_hour" between 1 and 200)
);--> statement-breakpoint
CREATE INDEX "automations_shop_idx" ON "automations" USING btree ("shop_id","status","trigger");--> statement-breakpoint

CREATE TABLE "automation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"automation_id" uuid NOT NULL REFERENCES "automations"("id"),
	"shop_id" uuid NOT NULL REFERENCES "shops"("id"),
	"trigger" text NOT NULL,
	"event_key" text NOT NULL,
	"correlation_id" text,
	"depth" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb,
	"error" text,
	"attempt" integer DEFAULT 1 NOT NULL,
	"duration_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_runs_status_chk" CHECK ("status" in ('succeeded','skipped','failed'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "automation_runs_dedupe_uq" ON "automation_runs" USING btree ("automation_id","event_key","attempt");--> statement-breakpoint
CREATE INDEX "automation_runs_created_idx" ON "automation_runs" USING btree ("automation_id","created_at");--> statement-breakpoint
CREATE TRIGGER automation_runs_immutable BEFORE UPDATE OR DELETE ON "automation_runs" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

CREATE TABLE "automation_cursors" (
	"name" text PRIMARY KEY NOT NULL,
	"last_created_at" timestamp with time zone NOT NULL,
	"last_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

-- Tasks, approval requests and recommendations: the only things automations and AI may create.
CREATE TABLE "commerce_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL REFERENCES "shops"("id"),
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source" text NOT NULL,
	"automation_id" uuid REFERENCES "automations"("id"),
	"related_type" text,
	"related_id" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"dedupe_key" text NOT NULL,
	"resolved_by" uuid REFERENCES "users"("id"),
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commerce_tasks_kind_chk" CHECK ("kind" in ('task','approval_request','recommendation','alert')),
	CONSTRAINT "commerce_tasks_source_chk" CHECK ("source" in ('automation','intelligence','user','system')),
	CONSTRAINT "commerce_tasks_status_chk" CHECK ("status" in ('open','done','dismissed'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_tasks_dedupe_uq" ON "commerce_tasks" USING btree ("shop_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "commerce_tasks_open_idx" ON "commerce_tasks" USING btree ("shop_id","status","created_at");--> statement-breakpoint

-- ---------------------------------------------------------------- imports (validated, previewed, approved, resumable, idempotent)
CREATE TABLE "commerce_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"shop_id" uuid NOT NULL REFERENCES "shops"("id"),
	"kind" text NOT NULL,
	"status" text DEFAULT 'preview' NOT NULL,
	"file_hash" text NOT NULL,
	"rows" jsonb NOT NULL,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"duplicates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"total_rows" integer NOT NULL,
	"processed_rows" integer DEFAULT 0 NOT NULL,
	"applied_rows" integer DEFAULT 0 NOT NULL,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"approved_by" uuid REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commerce_imports_kind_chk" CHECK ("kind" in ('products','suppliers','opening_stock')),
	CONSTRAINT "commerce_imports_status_chk" CHECK ("status" in ('preview','approved','processing','completed','failed','cancelled')),
	CONSTRAINT "commerce_imports_progress_chk" CHECK ("processed_rows" between 0 and "total_rows" and "applied_rows" <= "processed_rows")
);--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_imports_file_uq" ON "commerce_imports" USING btree ("shop_id","kind","file_hash") WHERE "status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "commerce_imports_status_idx" ON "commerce_imports" USING btree ("status","updated_at");
--> statement-breakpoint
-- Automation engine cursor scan over the outbox (time order). Plain index: built inside the migration transaction.
CREATE INDEX "events_created_id_idx" ON "domain_events" USING btree ("created_at","id");
