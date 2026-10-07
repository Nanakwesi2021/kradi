-- Phase 19: KREDI network. Additive. Network records are kept apart from the
-- credit ledger, billing, settlement and authentication: nothing here changes
-- a financial table, and no network table is read by a financial service.

-- ---------------------------------------------------------------- shops: sandbox marker (partner testing never touches real shops)
ALTER TABLE "shops" ADD COLUMN "is_sandbox" boolean DEFAULT false NOT NULL;--> statement-breakpoint

-- ---------------------------------------------------------------- membership + public profile (opt-in)
CREATE TABLE "network_memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL REFERENCES "shops"("id"),
	"merchant_id" uuid NOT NULL REFERENCES "merchants"("id"),
	"status" text DEFAULT 'active' NOT NULL,
	"scope" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"activated_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"reason" text,
	"updated_by" uuid REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "network_memberships_status_chk" CHECK ("status" in ('invited','pending','active','suspended','revoked','expired'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "network_memberships_shop_uq" ON "network_memberships" USING btree ("shop_id");--> statement-breakpoint

CREATE TABLE "shop_public_profiles" (
	"shop_id" uuid PRIMARY KEY NOT NULL REFERENCES "shops"("id"),
	"slug" text NOT NULL,
	"display_name" text NOT NULL,
	"category" text NOT NULL,
	"city" text NOT NULL,
	"area" text,
	"services" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"languages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"opening_hours" text,
	"is_public" boolean DEFAULT false NOT NULL,
	"indexable" boolean DEFAULT false NOT NULL,
	"updated_by" uuid REFERENCES "users"("id"),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shop_public_profiles_slug_chk" CHECK ("slug" ~ '^[a-z0-9]([a-z0-9-]{1,46}[a-z0-9])?$'),
	CONSTRAINT "shop_public_profiles_index_needs_public_chk" CHECK (NOT "indexable" OR "is_public")
);--> statement-breakpoint
CREATE UNIQUE INDEX "shop_public_profiles_slug_uq" ON "shop_public_profiles" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "shop_public_profiles_directory_idx" ON "shop_public_profiles" USING btree ("is_public","city","category");--> statement-breakpoint

-- ---------------------------------------------------------------- invitations (connect QR/link; partner and merchant invitations)
CREATE TABLE "network_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"issuer_merchant_id" uuid REFERENCES "merchants"("id"),
	"issuer_shop_id" uuid REFERENCES "shops"("id"),
	"token_hash" text NOT NULL,
	"scope" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"purpose" text NOT NULL,
	"max_uses" integer DEFAULT 1 NOT NULL,
	"uses" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "network_invitations_kind_chk" CHECK ("kind" in ('customer_connect','merchant','partner','organization')),
	CONSTRAINT "network_invitations_status_chk" CHECK ("status" in ('active','used','revoked','expired')),
	CONSTRAINT "network_invitations_uses_chk" CHECK ("max_uses" between 1 and 500 AND "uses" between 0 and "max_uses")
);--> statement-breakpoint
CREATE UNIQUE INDEX "network_invitations_token_uq" ON "network_invitations" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "network_invitations_shop_idx" ON "network_invitations" USING btree ("issuer_shop_id","created_at");--> statement-breakpoint

-- ---------------------------------------------------------------- consent (per purpose, recipient, categories; history immutable)
CREATE TABLE "network_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL REFERENCES "customers"("id"),
	"recipient_type" text NOT NULL,
	"recipient_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"categories" jsonb NOT NULL,
	"status" text DEFAULT 'granted' NOT NULL,
	"consent_version" text NOT NULL,
	"source" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "network_consents_recipient_chk" CHECK ("recipient_type" in ('shop','partner')),
	CONSTRAINT "network_consents_status_chk" CHECK ("status" in ('granted','revoked','expired')),
	CONSTRAINT "network_consents_categories_chk" CHECK (jsonb_typeof("categories") = 'array' AND jsonb_array_length("categories") > 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX "network_consents_live_uq" ON "network_consents" USING btree ("customer_id","recipient_type","recipient_id","purpose") WHERE "status" = 'granted';--> statement-breakpoint
CREATE INDEX "network_consents_recipient_idx" ON "network_consents" USING btree ("recipient_type","recipient_id","status");--> statement-breakpoint
CREATE TRIGGER network_consents_no_delete BEFORE DELETE ON "network_consents" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

CREATE TABLE "network_consent_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"consent_id" uuid NOT NULL REFERENCES "network_consents"("id"),
	"event" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"request_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "network_consent_events_event_chk" CHECK ("event" in ('granted','revoked','expired'))
);--> statement-breakpoint
CREATE INDEX "network_consent_events_consent_idx" ON "network_consent_events" USING btree ("consent_id","created_at");--> statement-breakpoint
CREATE TRIGGER network_consent_events_immutable BEFORE UPDATE OR DELETE ON "network_consent_events" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------- connections (customer ↔ shop through the network)
CREATE TABLE "network_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL REFERENCES "customers"("id"),
	"shop_id" uuid NOT NULL REFERENCES "shops"("id"),
	"account_id" uuid REFERENCES "customer_accounts"("id"),
	"status" text NOT NULL,
	"initiator" text NOT NULL,
	"invitation_id" uuid REFERENCES "network_invitations"("id"),
	"consent_id" uuid REFERENCES "network_consents"("id"),
	"purpose" text NOT NULL,
	"scope" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	"reason" text,
	CONSTRAINT "network_connections_status_chk" CHECK ("status" in ('requested','pending','accepted','rejected','suspended','revoked','expired')),
	CONSTRAINT "network_connections_initiator_chk" CHECK ("initiator" in ('customer','merchant'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "network_connections_live_uq" ON "network_connections" USING btree ("customer_id","shop_id") WHERE "status" in ('requested','pending','accepted');--> statement-breakpoint
CREATE INDEX "network_connections_shop_idx" ON "network_connections" USING btree ("shop_id","status");--> statement-breakpoint
CREATE TRIGGER network_connections_no_delete BEFORE DELETE ON "network_connections" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------- privacy access log (append-only)
CREATE TABLE "network_access_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"partner_app_id" uuid,
	"shop_id" uuid,
	"customer_id" uuid,
	"resource" text NOT NULL,
	"resource_count" integer DEFAULT 1 NOT NULL,
	"purpose" text NOT NULL,
	"scope" text,
	"consent_id" uuid,
	"request_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "network_access_log_actor_chk" CHECK ("actor_type" in ('user','customer','partner','admin','system'))
);--> statement-breakpoint
CREATE INDEX "network_access_log_shop_idx" ON "network_access_log" USING btree ("shop_id","created_at");--> statement-breakpoint
CREATE INDEX "network_access_log_customer_idx" ON "network_access_log" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "network_access_log_partner_idx" ON "network_access_log" USING btree ("partner_app_id","created_at");--> statement-breakpoint
CREATE TRIGGER network_access_log_immutable BEFORE UPDATE OR DELETE ON "network_access_log" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------- partners (the Phase 14 tables were never used: no rows to migrate)
ALTER TABLE "partner_apps" ADD COLUMN "lifecycle_status" text DEFAULT 'applied' NOT NULL;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "environment" text DEFAULT 'sandbox' NOT NULL;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "organization_name" text;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "business_purpose" text;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "technical_contact" text;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "security_contact" text;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "incident_contact" text;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "data_requirements" text;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "retention_days" integer;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "requested_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "security_review" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "reviewed_by" uuid REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "status_reason" text;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD COLUMN "secret_rotated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "partner_apps" ADD CONSTRAINT "partner_apps_lifecycle_chk" CHECK ("lifecycle_status" in ('applied','review','approved','sandbox','active','suspended','revoked'));--> statement-breakpoint
ALTER TABLE "partner_apps" ADD CONSTRAINT "partner_apps_environment_chk" CHECK ("environment" in ('sandbox','production'));--> statement-breakpoint

CREATE TABLE "partner_status_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"partner_app_id" uuid NOT NULL REFERENCES "partner_apps"("id"),
	"from_status" text,
	"to_status" text NOT NULL,
	"actor_id" uuid REFERENCES "users"("id"),
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TRIGGER partner_status_events_immutable BEFORE UPDATE OR DELETE ON "partner_status_events" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

ALTER TABLE "merchant_partner_installations" ADD COLUMN "shop_id" uuid REFERENCES "shops"("id");--> statement-breakpoint
ALTER TABLE "merchant_partner_installations" ADD COLUMN "scopes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "merchant_partner_installations" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "merchant_partner_installations" ADD COLUMN "revoked_by" uuid REFERENCES "users"("id");--> statement-breakpoint
DROP INDEX "merchant_partner_installations_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "merchant_partner_installations_shop_uq" ON "merchant_partner_installations" USING btree ("shop_id","partner_app_id") WHERE "status" = 'active';--> statement-breakpoint

CREATE TABLE "partner_access_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"partner_app_id" uuid NOT NULL REFERENCES "partner_apps"("id"),
	"installation_id" uuid NOT NULL REFERENCES "merchant_partner_installations"("id"),
	"token_hash" text NOT NULL,
	"scopes" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "partner_access_tokens_hash_uq" ON "partner_access_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "partner_access_tokens_installation_idx" ON "partner_access_tokens" USING btree ("installation_id","revoked_at");
