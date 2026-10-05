CREATE TABLE "intelligence_anomalies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"category" text NOT NULL,
	"rule" text NOT NULL,
	"severity" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"shop_id" uuid,
	"subject_type" text,
	"subject_id" text,
	"dedupe_key" text NOT NULL,
	"what" text NOT NULL,
	"why" text NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"next_step" text NOT NULL,
	"detector_version" text NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intelligence_anomalies_severity_chk" CHECK ("severity" in ('informational','low','medium','high','critical')),
	CONSTRAINT "intelligence_anomalies_status_chk" CHECK ("status" in ('open','confirmed','dismissed','false_positive','escalated','resolved'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "intelligence_anomalies_dedupe_uq" ON "intelligence_anomalies" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "intelligence_anomalies_status_idx" ON "intelligence_anomalies" USING btree ("status","severity","created_at");--> statement-breakpoint
CREATE INDEX "intelligence_anomalies_shop_idx" ON "intelligence_anomalies" USING btree ("shop_id");--> statement-breakpoint
ALTER TABLE "intelligence_anomalies" ADD CONSTRAINT "intelligence_anomalies_shop_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE TABLE "reminder_policies" (
	"shop_id" uuid PRIMARY KEY NOT NULL,
	"automation_enabled" boolean DEFAULT false NOT NULL,
	"cooldown_hours" integer DEFAULT 72 NOT NULL,
	"max_per_30_days" integer DEFAULT 3 NOT NULL,
	"quiet_start_hour" integer DEFAULT 21 NOT NULL,
	"quiet_end_hour" integer DEFAULT 9 NOT NULL,
	"min_days_since_last_payment" integer DEFAULT 7 NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_policies_bounds_chk" CHECK ("cooldown_hours" >= 24 and "max_per_30_days" between 1 and 6 and "quiet_start_hour" between 0 and 23 and "quiet_end_hour" between 0 and 23 and "min_days_since_last_payment" >= 0)
);
--> statement-breakpoint
ALTER TABLE "reminder_policies" ADD CONSTRAINT "reminder_policies_shop_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE TABLE "ai_usage_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid,
	"user_id" uuid,
	"feature" text NOT NULL,
	"intent" text,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"status" text NOT NULL,
	"policy_decision" text NOT NULL,
	"tools_requested" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tools_executed" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"cost_micros" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ai_usage_shop_created_idx" ON "ai_usage_events" USING btree ("shop_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_usage_created_idx" ON "ai_usage_events" USING btree ("created_at");
