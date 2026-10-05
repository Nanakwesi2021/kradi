-- Phase 13: organizations, regions, scoped roles, invitations, active shop, device status.
-- Additive only: no existing id, row, balance or ledger entry is changed. The organization
-- is the existing `merchants` row; every merchant owner becomes its org_owner (backfill).
ALTER TABLE "merchants" ADD COLUMN "country" text DEFAULT 'MA' NOT NULL;--> statement-breakpoint
ALTER TABLE "merchants" ADD COLUMN "currency" text DEFAULT 'MAD' NOT NULL;--> statement-breakpoint
ALTER TABLE "merchants" ADD CONSTRAINT "merchants_country_ma" CHECK ("country" = 'MA');--> statement-breakpoint
ALTER TABLE "merchants" ADD CONSTRAINT "merchants_currency_mad" CHECK ("currency" = 'MAD');--> statement-breakpoint
CREATE TABLE "regions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"name" text NOT NULL,
	"status" "record_status" DEFAULT 'active' NOT NULL,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "regions_name_len" CHECK (char_length("name") between 1 and 80)
);--> statement-breakpoint
CREATE UNIQUE INDEX "regions_merchant_name_uq" ON "regions" USING btree ("merchant_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "regions_id_merchant_uq" ON "regions" USING btree ("id","merchant_id");--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "region_id" uuid;--> statement-breakpoint
-- A shop can only be in a region of its own organization.
ALTER TABLE "shops" ADD CONSTRAINT "shops_region_same_org_fk" FOREIGN KEY ("region_id","merchant_id") REFERENCES "regions"("id","merchant_id");--> statement-breakpoint
CREATE INDEX "shops_merchant_region_idx" ON "shops" USING btree ("merchant_id","region_id");--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "active_shop_id" uuid REFERENCES "shops"("id");--> statement-breakpoint
ALTER TABLE "sync_devices" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_devices" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sync_devices" ADD CONSTRAINT "sync_devices_status_chk" CHECK ("status" in ('active','revoked'));--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "max_shops" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "max_regions" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_limits_chk" CHECK ("max_shops" >= 1 and "max_regions" >= 0 and "max_staff_members" >= 1);--> statement-breakpoint
CREATE TYPE "public"."org_role" AS ENUM('org_owner', 'org_admin', 'regional_manager', 'org_finance');--> statement-breakpoint
CREATE TABLE "organization_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"user_id" uuid NOT NULL REFERENCES "users"("id"),
	"role" "org_role" NOT NULL,
	"region_id" uuid,
	"status" "record_status" DEFAULT 'active' NOT NULL,
	"created_by" uuid REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_members_region_scope_chk" CHECK (("role" = 'regional_manager') = ("region_id" is not null)),
	CONSTRAINT "org_members_region_same_org_fk" FOREIGN KEY ("region_id","merchant_id") REFERENCES "regions"("id","merchant_id")
);--> statement-breakpoint
CREATE UNIQUE INDEX "org_members_merchant_user_uq" ON "organization_members" USING btree ("merchant_id","user_id");--> statement-breakpoint
CREATE INDEX "org_members_user_idx" ON "organization_members" USING btree ("user_id","status");--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"kind" text NOT NULL,
	"role" text NOT NULL,
	"shop_id" uuid REFERENCES "shops"("id"),
	"region_id" uuid REFERENCES "regions"("id"),
	"phone" text NOT NULL,
	"display_name" text NOT NULL,
	"token_hash" text NOT NULL UNIQUE,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"invited_by" uuid NOT NULL REFERENCES "users"("id"),
	"accepted_by" uuid REFERENCES "users"("id"),
	"accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitations_kind_chk" CHECK (
		("kind" = 'shop_staff' and "shop_id" is not null and "role" in ('manager','staff'))
		or ("kind" = 'org_member' and "role" in ('org_admin','regional_manager','org_finance') and (("role" = 'regional_manager') = ("region_id" is not null)))
	),
	CONSTRAINT "invitations_status_chk" CHECK ("status" in ('pending','accepted','revoked','expired'))
);--> statement-breakpoint
CREATE INDEX "invitations_merchant_status_idx" ON "invitations" USING btree ("merchant_id","status");--> statement-breakpoint
-- Backfill: every existing merchant owner is the owner of their organization. Nothing else changes.
INSERT INTO "organization_members" ("merchant_id", "user_id", "role", "created_by")
SELECT "id", "owner_user_id", 'org_owner', "owner_user_id" FROM "merchants"
ON CONFLICT DO NOTHING;
