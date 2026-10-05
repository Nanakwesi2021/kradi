-- Phase 16: reliability. Additive only (expand step): new tables, new nullable
-- or defaulted columns, new indexes. No existing column is changed or dropped.
CREATE TABLE "rate_limit_counters" (
	"bucket" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limit_counters_pk" PRIMARY KEY("bucket","window_start")
);--> statement-breakpoint
CREATE INDEX "rate_limit_counters_window_idx" ON "rate_limit_counters" USING btree ("window_start");--> statement-breakpoint
CREATE TABLE "job_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"timeout_at" timestamp with time zone NOT NULL,
	"result" jsonb,
	"error" text,
	"trace_id" text,
	CONSTRAINT "job_runs_status_chk" CHECK ("status" in ('running','succeeded','failed','skipped'))
);--> statement-breakpoint
CREATE INDEX "job_runs_job_started_idx" ON "job_runs" USING btree ("job","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "job_runs_running_uq" ON "job_runs" USING btree ("job") WHERE status = 'running';--> statement-breakpoint
CREATE TABLE "integrity_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"check" text NOT NULL,
	"severity" text NOT NULL,
	"shop_id" uuid REFERENCES "shops"("id"),
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid REFERENCES "users"("id"),
	"resolution" text,
	CONSTRAINT "integrity_findings_reference_unique" UNIQUE("reference"),
	CONSTRAINT "integrity_findings_severity_chk" CHECK ("severity" in ('critical','high','medium','low')),
	CONSTRAINT "integrity_findings_status_chk" CHECK ("status" in ('open','acknowledged','resolved'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "integrity_findings_open_uq" ON "integrity_findings" USING btree ("check","entity_id") WHERE status <> 'resolved';--> statement-breakpoint
CREATE INDEX "integrity_findings_status_idx" ON "integrity_findings" USING btree ("status","severity","last_seen_at");--> statement-breakpoint
ALTER TABLE "domain_events" ADD COLUMN "version" smallint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "domain_events" ADD COLUMN "correlation_id" text;--> statement-breakpoint
ALTER TABLE "domain_events" ADD COLUMN "trace_id" text;--> statement-breakpoint
ALTER TABLE "domain_events" ADD COLUMN "dispatch_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "domain_events" ADD COLUMN "dispatch_error" text;
--> statement-breakpoint
-- Index review (Phase 16 §12): admin reference/operation lookups scanned the whole audit log.
-- On a large production audit_logs, create these first with CREATE INDEX CONCURRENTLY (same names);
-- IF NOT EXISTS then makes these statements no-ops (docs/DATABASE_RUNBOOK.md).
CREATE INDEX IF NOT EXISTS "audit_meta_reference_idx" ON "audit_logs" USING btree (("metadata" ->> 'reference'));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_meta_original_reference_idx" ON "audit_logs" USING btree (("metadata" ->> 'originalReference'));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_shop_meta_operation_idx" ON "audit_logs" USING btree ("shop_id", ("metadata" ->> 'operationId'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "events_dispatch_queue_idx" ON "domain_events" USING btree ("created_at") WHERE published_at is null;
