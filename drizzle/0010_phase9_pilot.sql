CREATE TYPE "public"."cohort_status" AS ENUM('invited', 'onboarding', 'active', 'paused', 'completed', 'exited');--> statement-breakpoint
CREATE TABLE "pilot_cohorts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"status" "cohort_status" DEFAULT 'invited' NOT NULL,
	"environment" text DEFAULT 'pilot' NOT NULL,
	"start_date" timestamp with time zone,
	"end_date" timestamp with time zone,
	"rollout_percentage" integer DEFAULT 100 NOT NULL,
	"enabled_features" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"assigned_support_owner" uuid,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pilot_cohorts_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "pilot_cohort_memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cohort_id" uuid NOT NULL,
	"merchant_id" uuid NOT NULL,
	"shop_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pilot_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid,
	"shop_id" uuid,
	"submitted_by" uuid NOT NULL,
	"category" text NOT NULL,
	"satisfaction_score" integer,
	"ease_rating" integer,
	"balance_trust_score" integer,
	"pain_point" text,
	"suggested_improvement" text,
	"diagnostic_metadata" jsonb,
	"status" text DEFAULT 'new' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pilot_cohorts" ADD CONSTRAINT "pilot_cohorts_assigned_support_owner_users_id_fk" FOREIGN KEY ("assigned_support_owner") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pilot_cohort_memberships" ADD CONSTRAINT "pilot_cohort_memberships_cohort_id_pilot_cohorts_id_fk" FOREIGN KEY ("cohort_id") REFERENCES "public"."pilot_cohorts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pilot_cohort_memberships" ADD CONSTRAINT "pilot_cohort_memberships_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pilot_cohort_memberships" ADD CONSTRAINT "pilot_cohort_memberships_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pilot_cohort_memberships" ADD CONSTRAINT "pilot_cohort_memberships_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pilot_feedback" ADD CONSTRAINT "pilot_feedback_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pilot_feedback" ADD CONSTRAINT "pilot_feedback_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pilot_feedback" ADD CONSTRAINT "pilot_feedback_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pilot_cohort_memberships_uq" ON "pilot_cohort_memberships" USING btree ("cohort_id","shop_id");--> statement-breakpoint
CREATE INDEX "pilot_cohort_memberships_shop_idx" ON "pilot_cohort_memberships" USING btree ("shop_id");--> statement-breakpoint
CREATE INDEX "pilot_feedback_shop_idx" ON "pilot_feedback" USING btree ("shop_id");--> statement-breakpoint
CREATE INDEX "pilot_feedback_status_idx" ON "pilot_feedback" USING btree ("status","created_at");
