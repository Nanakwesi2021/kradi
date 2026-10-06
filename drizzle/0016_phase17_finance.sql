-- Phase 17: financial infrastructure. Additive, except two lifecycle fixes on
-- payment_refunds (see the end), whose effect is reported by
-- tests/phase17/migration.test.ts and docs/FINANCIAL_MIGRATION_RUNBOOK.md.
-- Domains stay separate: nothing here touches ledger_transactions or
-- customer_accounts (Domain A, the merchant–customer credit ledger).

-- ---------------------------------------------------------------- idempotency (all new financial mutations)
CREATE TABLE "idempotency_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"operation" text NOT NULL,
	"key" text NOT NULL,
	"actor_id" uuid REFERENCES "users"("id"),
	"organization_id" uuid REFERENCES "merchants"("id"),
	"shop_id" uuid REFERENCES "shops"("id"),
	"request_hash" text NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"result_reference" text,
	"response" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "idempotency_records_status_chk" CHECK ("status" in ('in_progress','succeeded','failed'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "idempotency_records_key_uq" ON "idempotency_records" USING btree ("scope","operation","key");--> statement-breakpoint

-- ---------------------------------------------------------------- fees (versioned, never edited)
CREATE TABLE "fee_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fee_type" text NOT NULL,
	"provider" text,
	"version" integer NOT NULL,
	"method" text NOT NULL,
	"bps" integer DEFAULT 0 NOT NULL,
	"fixed_minor" bigint DEFAULT 0 NOT NULL,
	"min_minor" bigint DEFAULT 0 NOT NULL,
	"max_minor" bigint,
	"currency" text DEFAULT 'MAD' NOT NULL,
	"rounding" text DEFAULT 'half_up' NOT NULL,
	"tax_treatment" text DEFAULT 'REQUIRES_LEGAL_REVIEW' NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"effective_to" timestamp with time zone,
	"note" text,
	"created_by" uuid REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fee_schedules_type_chk" CHECK ("fee_type" in ('payment_processing','platform','subscription','settlement','refund')),
	CONSTRAINT "fee_schedules_method_chk" CHECK ("method" in ('bps','fixed','bps_plus_fixed')),
	CONSTRAINT "fee_schedules_values_chk" CHECK ("bps" >= 0 and "bps" <= 10000 and "fixed_minor" >= 0 and "min_minor" >= 0 and ("max_minor" is null or "max_minor" >= "min_minor")),
	CONSTRAINT "fee_schedules_currency_chk" CHECK ("currency" = 'MAD'),
	CONSTRAINT "fee_schedules_rounding_chk" CHECK ("rounding" = 'half_up'),
	CONSTRAINT "fee_schedules_window_chk" CHECK ("effective_to" is null or "effective_to" > "effective_from")
);--> statement-breakpoint
CREATE UNIQUE INDEX "fee_schedules_version_uq" ON "fee_schedules" USING btree ("fee_type", coalesce("provider", ''), "version");--> statement-breakpoint
CREATE INDEX "fee_schedules_lookup_idx" ON "fee_schedules" USING btree ("fee_type","provider","effective_from");--> statement-breakpoint
-- A schedule is immutable once created; the only change allowed is closing it (effective_to, once).
CREATE OR REPLACE FUNCTION kredi_fee_schedule_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'KREDI_IMMUTABLE: DELETE on fee_schedules is not allowed' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.effective_to IS NOT NULL OR NEW.effective_to IS NULL
     OR (NEW.id, NEW.fee_type, NEW.provider, NEW.version, NEW.method, NEW.bps, NEW.fixed_minor, NEW.min_minor, NEW.max_minor, NEW.currency, NEW.rounding, NEW.effective_from)
        IS DISTINCT FROM (OLD.id, OLD.fee_type, OLD.provider, OLD.version, OLD.method, OLD.bps, OLD.fixed_minor, OLD.min_minor, OLD.max_minor, OLD.currency, OLD.rounding, OLD.effective_from) THEN
    RAISE EXCEPTION 'KREDI_IMMUTABLE: a fee schedule can only be closed (effective_to), once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER fee_schedules_guard BEFORE UPDATE OR DELETE ON "fee_schedules" FOR EACH ROW EXECUTE FUNCTION kredi_fee_schedule_guard();--> statement-breakpoint

-- ---------------------------------------------------------------- clearing journal (double entry, Domain D)
CREATE TABLE "accounting_periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"closing_started_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"closed_by" uuid REFERENCES "users"("id"),
	"evidence" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounting_periods_period_uq" UNIQUE("period"),
	CONSTRAINT "accounting_periods_period_chk" CHECK ("period" ~ '^[0-9]{4}-[0-9]{2}$'),
	CONSTRAINT "accounting_periods_status_chk" CHECK ("status" in ('open','closing','closed'))
);--> statement-breakpoint
CREATE TABLE "accounting_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"kind" text NOT NULL,
	"normal_side" text NOT NULL,
	"owner_type" text NOT NULL,
	"merchant_id" uuid REFERENCES "merchants"("id"),
	"provider" text,
	"currency" text DEFAULT 'MAD' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounting_accounts_code_uq" UNIQUE("code"),
	CONSTRAINT "accounting_accounts_kind_chk" CHECK ("kind" in ('provider_receivable','merchant_collections','provider_fees','merchant_settled_funds','settlement_adjustments','platform_revenue')),
	CONSTRAINT "accounting_accounts_side_chk" CHECK ("normal_side" in ('debit','credit')),
	CONSTRAINT "accounting_accounts_owner_chk" CHECK ("owner_type" in ('merchant','platform')),
	CONSTRAINT "accounting_accounts_currency_chk" CHECK ("currency" = 'MAD'),
	CONSTRAINT "accounting_accounts_merchant_chk" CHECK (("owner_type" = 'merchant') = ("merchant_id" is not null))
);--> statement-breakpoint
CREATE TABLE "journal_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"description" text NOT NULL,
	"currency" text DEFAULT 'MAD' NOT NULL,
	"reverses_entry_id" uuid REFERENCES "journal_entries"("id"),
	"correlation_id" text,
	"created_by" uuid REFERENCES "users"("id"),
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journal_entries_reference_uq" UNIQUE("reference"),
	CONSTRAINT "journal_entries_dedupe_uq" UNIQUE("dedupe_key"),
	CONSTRAINT "journal_entries_reverses_uq" UNIQUE("reverses_entry_id"),
	CONSTRAINT "journal_entries_currency_chk" CHECK ("currency" = 'MAD'),
	CONSTRAINT "journal_entries_source_chk" CHECK ("source_type" in ('payment','refund','settlement_batch','settlement_item','settlement_adjustment','reversal'))
);--> statement-breakpoint
CREATE INDEX "journal_entries_source_idx" ON "journal_entries" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX "journal_entries_posted_idx" ON "journal_entries" USING btree ("posted_at");--> statement-breakpoint
CREATE TABLE "journal_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL REFERENCES "journal_entries"("id"),
	"account_id" uuid NOT NULL REFERENCES "accounting_accounts"("id"),
	"side" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text DEFAULT 'MAD' NOT NULL,
	CONSTRAINT "journal_lines_side_chk" CHECK ("side" in ('debit','credit')),
	CONSTRAINT "journal_lines_amount_chk" CHECK ("amount_minor" > 0),
	CONSTRAINT "journal_lines_currency_chk" CHECK ("currency" = 'MAD')
);--> statement-breakpoint
CREATE INDEX "journal_lines_entry_idx" ON "journal_lines" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "journal_lines_account_idx" ON "journal_lines" USING btree ("account_id");--> statement-breakpoint
CREATE TRIGGER journal_entries_immutable BEFORE UPDATE OR DELETE ON "journal_entries" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint
CREATE TRIGGER journal_lines_immutable BEFORE UPDATE OR DELETE ON "journal_lines" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint
CREATE TRIGGER journal_entries_no_truncate BEFORE TRUNCATE ON "journal_entries" FOR EACH STATEMENT EXECUTE FUNCTION kredi_reject_truncate();--> statement-breakpoint
CREATE TRIGGER journal_lines_no_truncate BEFORE TRUNCATE ON "journal_lines" FOR EACH STATEMENT EXECUTE FUNCTION kredi_reject_truncate();--> statement-breakpoint
-- Every entry balances (Σ debit = Σ credit, ≥ 2 lines), checked at COMMIT: an unbalanced entry cannot exist.
CREATE OR REPLACE FUNCTION kredi_check_journal_balanced() RETURNS trigger AS $$
DECLARE
  d bigint; c bigint; n int;
BEGIN
  SELECT coalesce(sum(amount_minor) filter (where side = 'debit'), 0), coalesce(sum(amount_minor) filter (where side = 'credit'), 0), count(*)
    INTO d, c, n FROM journal_lines WHERE entry_id = NEW.entry_id;
  IF d <> c OR n < 2 THEN
    RAISE EXCEPTION 'KREDI_UNBALANCED_JOURNAL: entry % debits % credits % lines %', NEW.entry_id, d, c, n USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_lines_balanced AFTER INSERT ON "journal_lines" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION kredi_check_journal_balanced();--> statement-breakpoint
-- No posting into a period that is closing or closed (corrections go to the open period, as new entries).
CREATE OR REPLACE FUNCTION kredi_check_period_open() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM accounting_periods WHERE period = to_char(NEW.posted_at at time zone 'UTC', 'YYYY-MM') AND status <> 'open') THEN
    RAISE EXCEPTION 'KREDI_PERIOD_CLOSED: % is not open', to_char(NEW.posted_at at time zone 'UTC', 'YYYY-MM') USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER journal_entries_period_open BEFORE INSERT ON "journal_entries" FOR EACH ROW EXECUTE FUNCTION kredi_check_period_open();--> statement-breakpoint

-- ---------------------------------------------------------------- provider statements and reconciliation (Domain C)
CREATE TABLE "provider_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"provider_txn_id" text NOT NULL,
	"kind" text NOT NULL,
	"provider_reference" text,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"status" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"settlement_reference" text,
	"raw" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_transactions_kind_chk" CHECK ("kind" in ('payment','refund','fee','adjustment','chargeback')),
	CONSTRAINT "provider_transactions_amount_chk" CHECK ("amount_minor" > 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX "provider_transactions_txn_uq" ON "provider_transactions" USING btree ("provider","provider_txn_id");--> statement-breakpoint
CREATE INDEX "provider_transactions_ref_idx" ON "provider_transactions" USING btree ("provider","provider_reference");--> statement-breakpoint
CREATE INDEX "provider_transactions_occurred_idx" ON "provider_transactions" USING btree ("provider","occurred_at");--> statement-breakpoint
CREATE TABLE "financial_reconciliation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"provider" text NOT NULL,
	"scope" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"window_end" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"kredi_count" integer DEFAULT 0 NOT NULL,
	"provider_count" integer DEFAULT 0 NOT NULL,
	"matched_count" integer DEFAULT 0 NOT NULL,
	"unmatched_count" integer DEFAULT 0 NOT NULL,
	"exception_count" integer DEFAULT 0 NOT NULL,
	"kredi_total_minor" bigint DEFAULT 0 NOT NULL,
	"provider_total_minor" bigint DEFAULT 0 NOT NULL,
	"difference_minor" bigint DEFAULT 0 NOT NULL,
	"started_by" uuid REFERENCES "users"("id"),
	"correlation_id" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"closed_by" uuid REFERENCES "users"("id"),
	CONSTRAINT "financial_reconciliation_runs_reference_uq" UNIQUE("reference"),
	CONSTRAINT "financial_reconciliation_runs_scope_chk" CHECK ("scope" in ('payments','settlement')),
	CONSTRAINT "financial_reconciliation_runs_status_chk" CHECK ("status" in ('open','matched','partially_matched','exception','resolved','closed')),
	CONSTRAINT "financial_reconciliation_runs_window_chk" CHECK ("window_end" > "window_start")
);--> statement-breakpoint
CREATE INDEX "financial_reconciliation_runs_idx" ON "financial_reconciliation_runs" USING btree ("provider","scope","window_start");--> statement-breakpoint
CREATE TABLE "reconciliation_matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL REFERENCES "financial_reconciliation_runs"("id"),
	"payment_id" uuid REFERENCES "payments"("id"),
	"refund_id" uuid REFERENCES "payment_refunds"("id"),
	"provider_transaction_id" uuid REFERENCES "provider_transactions"("id"),
	"settlement_item_id" uuid,
	"result" text NOT NULL,
	"rule" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reconciliation_matches_result_chk" CHECK ("result" in ('matched','unmatched','mismatch'))
);--> statement-breakpoint
CREATE INDEX "reconciliation_matches_run_idx" ON "reconciliation_matches" USING btree ("run_id","result");--> statement-breakpoint
CREATE INDEX "reconciliation_matches_payment_idx" ON "reconciliation_matches" USING btree ("payment_id");--> statement-breakpoint
CREATE TABLE "reconciliation_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"run_id" uuid REFERENCES "financial_reconciliation_runs"("id"),
	"type" text NOT NULL,
	"severity" text NOT NULL,
	"provider" text NOT NULL,
	"internal_reference" text,
	"external_reference" text,
	"payment_id" uuid REFERENCES "payments"("id"),
	"settlement_batch_id" uuid,
	"shop_id" uuid REFERENCES "shops"("id"),
	"amount_minor" bigint,
	"expected_minor" bigint,
	"difference_minor" bigint,
	"currency" text DEFAULT 'MAD' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"dedupe_key" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"assigned_to" uuid REFERENCES "users"("id"),
	"resolution" text,
	"resolved_by" uuid REFERENCES "users"("id"),
	"resolved_at" timestamp with time zone,
	"approval_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reconciliation_exceptions_reference_uq" UNIQUE("reference"),
	CONSTRAINT "reconciliation_exceptions_type_chk" CHECK ("type" in ('missing_at_provider','missing_in_kredi','amount_mismatch','currency_mismatch','duplicate_provider_txn','status_mismatch','unknown_provider_reference','delayed_settlement','unexpected_refund','unexpected_reversal','fee_mismatch','settlement_total_mismatch','ledger_missing','refund_mismatch')),
	CONSTRAINT "reconciliation_exceptions_severity_chk" CHECK ("severity" in ('critical','high','medium','low')),
	CONSTRAINT "reconciliation_exceptions_status_chk" CHECK ("status" in ('open','investigating','resolved','waived','escalated')),
	CONSTRAINT "reconciliation_exceptions_resolution_chk" CHECK ("status" not in ('resolved','waived') or ("resolution" is not null and "resolved_by" is not null and "resolved_at" is not null))
);--> statement-breakpoint
CREATE UNIQUE INDEX "reconciliation_exceptions_open_uq" ON "reconciliation_exceptions" USING btree ("dedupe_key") WHERE status in ('open','investigating','escalated');--> statement-breakpoint
CREATE INDEX "reconciliation_exceptions_status_idx" ON "reconciliation_exceptions" USING btree ("status","severity","created_at");--> statement-breakpoint
CREATE INDEX "reconciliation_exceptions_payment_idx" ON "reconciliation_exceptions" USING btree ("payment_id");--> statement-breakpoint
CREATE TRIGGER reconciliation_exceptions_no_delete BEFORE DELETE ON "reconciliation_exceptions" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint
CREATE TABLE "reconciliation_exception_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exception_id" uuid NOT NULL REFERENCES "reconciliation_exceptions"("id"),
	"from_status" text,
	"to_status" text NOT NULL,
	"actor_id" uuid REFERENCES "users"("id"),
	"note" text,
	"request_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "reconciliation_exception_events_idx" ON "reconciliation_exception_events" USING btree ("exception_id","created_at");--> statement-breakpoint
CREATE TRIGGER reconciliation_exception_events_immutable BEFORE UPDATE OR DELETE ON "reconciliation_exception_events" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------- settlement (Domain D, sandbox only until approved)
CREATE TABLE "settlement_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"provider" text NOT NULL,
	"provider_settlement_ref" text NOT NULL,
	"currency" text DEFAULT 'MAD' NOT NULL,
	"settlement_date" date NOT NULL,
	"gross_minor" bigint NOT NULL,
	"fees_minor" bigint NOT NULL,
	"adjustments_minor" bigint DEFAULT 0 NOT NULL,
	"net_minor" bigint NOT NULL,
	"item_count" integer NOT NULL,
	"status" text DEFAULT 'created' NOT NULL,
	"reconciliation_status" text DEFAULT 'open' NOT NULL,
	"correlation_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "settlement_batches_reference_uq" UNIQUE("reference"),
	CONSTRAINT "settlement_batches_currency_chk" CHECK ("currency" = 'MAD'),
	CONSTRAINT "settlement_batches_fees_chk" CHECK ("fees_minor" >= 0 and "item_count" >= 0),
	CONSTRAINT "settlement_batches_balance_chk" CHECK ("net_minor" = "gross_minor" - "fees_minor" + "adjustments_minor"),
	CONSTRAINT "settlement_batches_status_chk" CHECK ("status" in ('created','pending','processing','settled','failed','reversed')),
	CONSTRAINT "settlement_batches_recon_chk" CHECK ("reconciliation_status" in ('open','matched','partially_matched','exception','resolved','closed'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "settlement_batches_provider_ref_uq" ON "settlement_batches" USING btree ("provider","provider_settlement_ref");--> statement-breakpoint
CREATE TABLE "settlement_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL REFERENCES "settlement_batches"("id"),
	"provider_txn_id" text NOT NULL,
	"kind" text NOT NULL,
	"provider_reference" text,
	"payment_id" uuid REFERENCES "payments"("id"),
	"refund_id" uuid REFERENCES "payment_refunds"("id"),
	"merchant_id" uuid REFERENCES "merchants"("id"),
	"shop_id" uuid REFERENCES "shops"("id"),
	"gross_minor" bigint NOT NULL,
	"fee_minor" bigint NOT NULL,
	"net_minor" bigint NOT NULL,
	"expected_fee_minor" bigint,
	"fee_schedule_id" uuid REFERENCES "fee_schedules"("id"),
	"fee_schedule_version" integer,
	"currency" text DEFAULT 'MAD' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settlement_items_kind_chk" CHECK ("kind" in ('payment','refund')),
	CONSTRAINT "settlement_items_currency_chk" CHECK ("currency" = 'MAD'),
	CONSTRAINT "settlement_items_balance_chk" CHECK ("net_minor" = "gross_minor" - "fee_minor"),
	CONSTRAINT "settlement_items_sign_chk" CHECK (("kind" = 'payment' and "gross_minor" > 0) or ("kind" = 'refund' and "gross_minor" < 0)),
	CONSTRAINT "settlement_items_fee_chk" CHECK ("fee_minor" >= 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX "settlement_items_txn_uq" ON "settlement_items" USING btree ("batch_id","provider_txn_id");--> statement-breakpoint
CREATE INDEX "settlement_items_payment_idx" ON "settlement_items" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "settlement_items_shop_idx" ON "settlement_items" USING btree ("shop_id","created_at");--> statement-breakpoint
CREATE TRIGGER settlement_items_immutable BEFORE UPDATE OR DELETE ON "settlement_items" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint
CREATE TABLE "settlement_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL REFERENCES "settlement_batches"("id"),
	"source" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text DEFAULT 'MAD' NOT NULL,
	"reason" text NOT NULL,
	"evidence" text,
	"status" text NOT NULL,
	"requested_by" uuid REFERENCES "users"("id"),
	"approval_id" uuid,
	"journal_entry_id" uuid REFERENCES "journal_entries"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settlement_adjustments_source_chk" CHECK ("source" in ('provider','manual')),
	CONSTRAINT "settlement_adjustments_amount_chk" CHECK ("amount_minor" <> 0),
	CONSTRAINT "settlement_adjustments_currency_chk" CHECK ("currency" = 'MAD'),
	CONSTRAINT "settlement_adjustments_status_chk" CHECK ("status" in ('pending_approval','posted','rejected'))
);--> statement-breakpoint
CREATE INDEX "settlement_adjustments_batch_idx" ON "settlement_adjustments" USING btree ("batch_id");--> statement-breakpoint

-- ---------------------------------------------------------------- payments: ledger status is a closed set
ALTER TABLE "payments" ADD CONSTRAINT "payments_ledger_status_chk" CHECK ("ledger_status" in ('not_posted','posted','needs_review'));--> statement-breakpoint

-- ---------------------------------------------------------------- refunds: explicit lifecycle, failed attempts kept
-- Before: pending | succeeded | failed, one row per payment, failed rows DELETED to allow a retry
-- (financial history lost). After: requested → approved → processing → completed | failed | cancelled,
-- failed and cancelled rows kept; at most one live refund per payment. Same meaning, new names:
-- pending → processing, succeeded → completed.
ALTER TABLE "payment_refunds" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD COLUMN "approved_by" uuid REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD COLUMN "correlation_id" text;--> statement-breakpoint
UPDATE "payment_refunds" SET "status" = 'processing' WHERE "status" = 'pending';--> statement-breakpoint
UPDATE "payment_refunds" SET "status" = 'completed', "completed_at" = "updated_at" WHERE "status" = 'succeeded';--> statement-breakpoint
ALTER TABLE "payment_refunds" ALTER COLUMN "status" SET DEFAULT 'requested';--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_status_chk" CHECK ("status" in ('requested','approved','processing','completed','failed','cancelled'));--> statement-breakpoint
CREATE UNIQUE INDEX "payment_refunds_idempotency_uq" ON "payment_refunds" USING btree ("idempotency_key");--> statement-breakpoint
DROP INDEX "payment_refunds_one_per_payment";--> statement-breakpoint
CREATE UNIQUE INDEX "payment_refunds_one_live_per_payment" ON "payment_refunds" USING btree ("payment_id") WHERE status not in ('failed','cancelled');--> statement-breakpoint
CREATE TRIGGER payment_refunds_no_delete BEFORE DELETE ON "payment_refunds" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------- admin approvals: explicit "executing" step
ALTER TABLE "admin_approvals" DROP CONSTRAINT "admin_approvals_status_chk";--> statement-breakpoint
ALTER TABLE "admin_approvals" ADD CONSTRAINT "admin_approvals_status_chk" CHECK ("status" in ('pending','executing','executed','rejected','cancelled','expired','failed'));--> statement-breakpoint

-- ---------------------------------------------------------------- sandbox provider: idempotent refunds (development only)
ALTER TABLE "sandbox_provider_payments" ADD COLUMN "refund_idempotency_key" text;--> statement-breakpoint
ALTER TABLE "sandbox_provider_payments" ADD COLUMN "refund_reference" text;--> statement-breakpoint
ALTER TABLE "sandbox_provider_payments" ADD COLUMN "refunded_at" timestamp with time zone;
