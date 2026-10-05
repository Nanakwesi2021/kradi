CREATE TYPE "public"."merchant_lifecycle_status" AS ENUM('lead', 'invited', 'registered', 'onboarding', 'activated', 'active', 'at_risk', 'dormant', 'churned', 'reactivated');--> statement-breakpoint
CREATE TYPE "public"."customer_lifecycle_status" AS ENUM('invited', 'registered', 'active', 'credit_active', 'repaid', 'inactive');--> statement-breakpoint
CREATE TYPE "public"."referral_status" AS ENUM('created', 'clicked', 'signed_up', 'activated', 'qualified', 'rewarded', 'rejected', 'expired');--> statement-breakpoint
CREATE TYPE "public"."crm_task_status" AS ENUM('open', 'in_progress', 'waiting', 'completed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."crm_task_priority" AS ENUM('p0_urgent', 'p1_high', 'p2_normal', 'p3_low');--> statement-breakpoint
CREATE TYPE "public"."experiment_status" AS ENUM('draft', 'running', 'paused', 'concluded');--> statement-breakpoint
CREATE TYPE "public"."subscription_status" AS ENUM('trialing', 'active', 'past_due', 'cancelled', 'paused');--> statement-breakpoint
CREATE TABLE "subscription_plans" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"price_monthly_minor" integer DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'MAD' NOT NULL,
	"max_active_customers" integer DEFAULT 50 NOT NULL,
	"max_staff_members" integer DEFAULT 2 NOT NULL,
	"features" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "merchant_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL,
	"plan_id" text NOT NULL,
	"status" "public"."subscription_status" DEFAULT 'trialing' NOT NULL,
	"trial_starts_at" timestamp with time zone,
	"trial_ends_at" timestamp with time zone,
	"current_period_starts_at" timestamp with time zone,
	"current_period_ends_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"payment_method" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "merchant_crm_profiles" (
	"merchant_id" uuid PRIMARY KEY NOT NULL,
	"lifecycle_status" "public"."merchant_lifecycle_status" DEFAULT 'registered' NOT NULL,
	"health_score" integer DEFAULT 100 NOT NULL,
	"churn_risk_score" integer DEFAULT 0 NOT NULL,
	"churn_risk_reason" text,
	"segment" text DEFAULT 'new' NOT NULL,
	"assigned_owner_id" uuid,
	"acquisition_source" text DEFAULT 'organic' NOT NULL,
	"acquisition_campaign" text,
	"acquisition_medium" text,
	"referrer_merchant_id" uuid,
	"region" text,
	"city" text,
	"notes" text,
	"last_activity_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"churned_at" timestamp with time zone,
	"reactivated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "crm_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL,
	"assigned_to" uuid,
	"title" text NOT NULL,
	"description" text,
	"priority" "public"."crm_task_priority" DEFAULT 'p2_normal' NOT NULL,
	"status" "public"."crm_task_status" DEFAULT 'open' NOT NULL,
	"due_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "merchant_referral_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"qr_token" text NOT NULL,
	"total_referrals_count" integer DEFAULT 0 NOT NULL,
	"qualified_referrals_count" integer DEFAULT 0 NOT NULL,
	"rewarded_count" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "merchant_referral_codes_merchant_id_unique" UNIQUE("merchant_id"),
	CONSTRAINT "merchant_referral_codes_code_unique" UNIQUE("code"),
	CONSTRAINT "merchant_referral_codes_qr_token_unique" UNIQUE("qr_token")
);--> statement-breakpoint
CREATE TABLE "merchant_referrals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"referrer_merchant_id" uuid NOT NULL,
	"referral_code" text NOT NULL,
	"referred_merchant_id" uuid,
	"referred_phone" text,
	"channel" text DEFAULT 'link' NOT NULL,
	"status" "public"."referral_status" DEFAULT 'created' NOT NULL,
	"device_fingerprint" text,
	"ip_subnet" text,
	"rejection_reason" text,
	"qualified_at" timestamp with time zone,
	"rewarded_at" timestamp with time zone,
	"reward_type" text,
	"reward_details" jsonb DEFAULT '{}'::jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "campaign_attributions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_name" text NOT NULL,
	"source" text NOT NULL,
	"medium" text,
	"landing_page" text,
	"visitor_session_id" text,
	"merchant_id" uuid,
	"converted_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "marketing_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"consent_type" text NOT NULL,
	"is_opted_in" boolean DEFAULT false NOT NULL,
	"opted_in_at" timestamp with time zone,
	"opted_out_at" timestamp with time zone,
	"source" text DEFAULT 'user_settings' NOT NULL,
	"ip_address" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "in_app_announcements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"locale" text DEFAULT 'all' NOT NULL,
	"target_audience" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"cta_text" text,
	"cta_url" text,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "announcement_reads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"announcement_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dismissed_at" timestamp with time zone
);--> statement-breakpoint
CREATE TABLE "product_experiments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"variants" jsonb DEFAULT '[{"key":"control","weight":50},{"key":"variant_b","weight":50}]'::jsonb NOT NULL,
	"target_audience" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "public"."experiment_status" DEFAULT 'draft' NOT NULL,
	"winner_variant" text,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_experiments_key_unique" UNIQUE("key")
);--> statement-breakpoint
CREATE TABLE "experiment_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"experiment_key" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"assigned_variant" text NOT NULL,
	"allocated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "merchant_subscriptions" ADD CONSTRAINT "merchant_subscriptions_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_subscriptions" ADD CONSTRAINT "merchant_subscriptions_plan_id_subscription_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."subscription_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_crm_profiles" ADD CONSTRAINT "merchant_crm_profiles_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_crm_profiles" ADD CONSTRAINT "merchant_crm_profiles_assigned_owner_id_users_id_fk" FOREIGN KEY ("assigned_owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_crm_profiles" ADD CONSTRAINT "merchant_crm_profiles_referrer_merchant_id_merchants_id_fk" FOREIGN KEY ("referrer_merchant_id") REFERENCES "public"."merchants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_referral_codes" ADD CONSTRAINT "merchant_referral_codes_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_referrals" ADD CONSTRAINT "merchant_referrals_referrer_merchant_id_merchants_id_fk" FOREIGN KEY ("referrer_merchant_id") REFERENCES "public"."merchants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_referrals" ADD CONSTRAINT "merchant_referrals_referred_merchant_id_merchants_id_fk" FOREIGN KEY ("referred_merchant_id") REFERENCES "public"."merchants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_attributions" ADD CONSTRAINT "campaign_attributions_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_consents" ADD CONSTRAINT "marketing_consents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "in_app_announcements" ADD CONSTRAINT "in_app_announcements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcement_reads" ADD CONSTRAINT "announcement_reads_announcement_id_in_app_announcements_id_fk" FOREIGN KEY ("announcement_id") REFERENCES "public"."in_app_announcements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcement_reads" ADD CONSTRAINT "announcement_reads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "merchant_subscriptions_merchant_idx" ON "merchant_subscriptions" USING btree ("merchant_id");--> statement-breakpoint
CREATE INDEX "merchant_crm_lifecycle_idx" ON "merchant_crm_profiles" USING btree ("lifecycle_status");--> statement-breakpoint
CREATE INDEX "merchant_crm_segment_idx" ON "merchant_crm_profiles" USING btree ("segment");--> statement-breakpoint
CREATE INDEX "merchant_crm_health_idx" ON "merchant_crm_profiles" USING btree ("health_score");--> statement-breakpoint
CREATE INDEX "crm_tasks_merchant_idx" ON "crm_tasks" USING btree ("merchant_id");--> statement-breakpoint
CREATE INDEX "crm_tasks_status_idx" ON "crm_tasks" USING btree ("status");--> statement-breakpoint
CREATE INDEX "merchant_referrals_referrer_idx" ON "merchant_referrals" USING btree ("referrer_merchant_id");--> statement-breakpoint
CREATE INDEX "merchant_referrals_referred_idx" ON "merchant_referrals" USING btree ("referred_merchant_id");--> statement-breakpoint
CREATE INDEX "merchant_referrals_status_idx" ON "merchant_referrals" USING btree ("status");--> statement-breakpoint
CREATE INDEX "campaign_attributions_campaign_idx" ON "campaign_attributions" USING btree ("campaign_name");--> statement-breakpoint
CREATE INDEX "campaign_attributions_merchant_idx" ON "campaign_attributions" USING btree ("merchant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_consents_user_channel_type_uq" ON "marketing_consents" USING btree ("user_id","channel","consent_type");--> statement-breakpoint
CREATE INDEX "in_app_announcements_active_idx" ON "in_app_announcements" USING btree ("is_active","starts_at","ends_at");--> statement-breakpoint
CREATE UNIQUE INDEX "announcement_reads_uq" ON "announcement_reads" USING btree ("announcement_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "experiment_allocations_uq" ON "experiment_allocations" USING btree ("experiment_key","entity_type","entity_id");
