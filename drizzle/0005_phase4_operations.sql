ALTER TYPE "public"."notification_status" ADD VALUE 'delivered' BEFORE 'failed';--> statement-breakpoint
CREATE TABLE "product_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"shop_id" uuid,
	"role" text,
	"props" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "notifications_status_idx";--> statement-breakpoint
ALTER TABLE "customer_accounts" ADD COLUMN "name_search" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_accounts" ADD COLUMN "notes" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "sms_opt_out" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "whatsapp_opt_in" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "preferred_locale" "locale";--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "event_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "account_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "transaction_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "delivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "qr_tokens" ADD COLUMN "consumed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "product_events_name_created_idx" ON "product_events" USING btree ("name","created_at");--> statement-breakpoint
CREATE INDEX "product_events_shop_created_idx" ON "product_events" USING btree ("shop_id","created_at");--> statement-breakpoint
CREATE INDEX "accounts_shop_name_search_idx" ON "customer_accounts" USING btree ("shop_id","name_search");--> statement-breakpoint
CREATE INDEX "accounts_shop_activity_idx" ON "customer_accounts" USING btree ("shop_id","last_activity_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_event_uq" ON "notifications" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "notifications_tx_idx" ON "notifications" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "notifications_provider_ref_idx" ON "notifications" USING btree ("provider_reference");--> statement-breakpoint
CREATE INDEX "notifications_status_idx" ON "notifications" USING btree ("status","next_attempt_at");--> statement-breakpoint
-- Backfill the folded search name. Same rules as foldName() in src/lib/search.ts
-- (tests/unit/search-fold.test.ts checks both give the same result).
UPDATE "customer_accounts" SET "name_search" = btrim(regexp_replace(lower(translate(regexp_replace(normalize("display_name", NFKD), '[̀-ًͯ-ٰٟـ]', '', 'g'), 'ٱىة', 'ايه')), '\s+', ' ', 'g'));
