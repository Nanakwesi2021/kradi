CREATE TYPE "public"."reconciliation_result" AS ENUM('match', 'mismatch');--> statement-breakpoint
ALTER TYPE "public"."dispute_status" ADD VALUE 'under_review' BEFORE 'resolved';--> statement-breakpoint
CREATE TABLE "domain_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"type" text NOT NULL,
	"aggregate_type" text NOT NULL,
	"aggregate_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "reconciliation_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"shop_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"result" "reconciliation_result" NOT NULL,
	"stored_balance_minor" bigint NOT NULL,
	"ledger_balance_minor" bigint NOT NULL,
	"chain_break_seq" bigint,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reconciliation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"started_by" uuid NOT NULL,
	"accounts_checked" integer NOT NULL,
	"mismatches" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ledger_transactions" DROP CONSTRAINT "ledger_transactions_account_id_customer_accounts_id_fk";
--> statement-breakpoint
DROP INDEX "ledger_account_created_idx";--> statement-breakpoint
DROP INDEX "accounts_shop_balance_idx";--> statement-breakpoint
DROP INDEX "ledger_shop_created_idx";--> statement-breakpoint
ALTER TABLE "ledger_transactions" ALTER COLUMN "client_operation_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD COLUMN "account_seq" bigint;--> statement-breakpoint
-- Backfill the per-account sequence for rows written before this migration.
-- Only pre-production development data exists at this point. The immutability
-- trigger is suspended for this single statement and re-enabled immediately.
ALTER TABLE "ledger_transactions" DISABLE TRIGGER "ledger_transactions_immutable";--> statement-breakpoint
UPDATE "ledger_transactions" lt SET "account_seq" = s.seq
  FROM (
    SELECT "id", row_number() OVER (
      PARTITION BY "account_id"
      ORDER BY "created_at", CASE WHEN "type" = 'reversal' THEN 0 ELSE 1 END, "id"
    ) AS seq
    FROM "ledger_transactions"
  ) s
  WHERE lt."id" = s."id";--> statement-breakpoint
ALTER TABLE "ledger_transactions" ENABLE TRIGGER "ledger_transactions_immutable";--> statement-breakpoint
ALTER TABLE "ledger_transactions" ALTER COLUMN "account_seq" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD COLUMN "client_recorded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD COLUMN "device_id" text;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD COLUMN "session_id" uuid;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD COLUMN "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD COLUMN "posted_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "domain_events" ADD CONSTRAINT "domain_events_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_findings" ADD CONSTRAINT "reconciliation_findings_run_id_reconciliation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."reconciliation_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_runs" ADD CONSTRAINT "reconciliation_runs_started_by_users_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "events_unpublished_idx" ON "domain_events" USING btree ("published_at","created_at");--> statement-breakpoint
CREATE INDEX "events_aggregate_idx" ON "domain_events" USING btree ("aggregate_id");--> statement-breakpoint
CREATE INDEX "recon_findings_run_idx" ON "reconciliation_findings" USING btree ("run_id","result");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_id_shop_uq" ON "customer_accounts" USING btree ("id","shop_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_account_seq_uq" ON "ledger_transactions" USING btree ("account_id","account_seq");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_id_account_uq" ON "ledger_transactions" USING btree ("id","account_id");--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_account_shop_fk" FOREIGN KEY ("account_id","shop_id") REFERENCES "public"."customer_accounts"("id","shop_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_reverses_same_account_fk" FOREIGN KEY ("reverses_transaction_id","account_id") REFERENCES "public"."ledger_transactions"("id","account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_shop_balance_idx" ON "customer_accounts" USING btree ("shop_id","balance_minor","id");--> statement-breakpoint
CREATE INDEX "ledger_shop_created_idx" ON "ledger_transactions" USING btree ("shop_id","created_at","id");--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_seq_positive" CHECK ("ledger_transactions"."account_seq" > 0);--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_reversal_link" CHECK (("ledger_transactions"."type" = 'reversal') = ("ledger_transactions"."reverses_transaction_id" is not null));--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_payment_method" CHECK (("ledger_transactions"."type" = 'payment') = ("ledger_transactions"."payment_method" is not null));