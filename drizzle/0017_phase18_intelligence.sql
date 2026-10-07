-- Phase 18: intelligence registry, predictions (shadow/active), feedback.
-- Additive only. Nothing here references or changes a financial table's data:
-- predictions and feedback are DERIVED/PREDICTED/GENERATED data, kept apart
-- from the ledger, payments, settlement and reconciliation records.

-- ---------------------------------------------------------------- model deployment state (registry lives in code)
CREATE TABLE "model_deployments" (
	"model_id" text PRIMARY KEY NOT NULL,
	"active_version" text,
	"shadow_version" text,
	"updated_by" uuid REFERENCES "users"("id"),
	"reason" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_deployments_distinct_chk" CHECK ("shadow_version" is null or "active_version" is null or "shadow_version" <> "active_version")
);--> statement-breakpoint
CREATE TABLE "model_deployment_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"model_id" text NOT NULL,
	"from_active" text,
	"to_active" text,
	"from_shadow" text,
	"to_shadow" text,
	"action" text NOT NULL,
	"actor_id" uuid REFERENCES "users"("id"),
	"reason" text NOT NULL,
	"request_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_deployment_events_action_chk" CHECK ("action" in ('deploy','shadow','rollback','retire'))
);--> statement-breakpoint
CREATE INDEX "model_deployment_events_model_idx" ON "model_deployment_events" USING btree ("model_id","created_at");--> statement-breakpoint
CREATE TRIGGER model_deployment_events_immutable BEFORE UPDATE OR DELETE ON "model_deployment_events" FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------- predictions (one row per model version, subject, data day)
CREATE TABLE "intelligence_predictions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"model_id" text NOT NULL,
	"model_version" text NOT NULL,
	"mode" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"shop_id" uuid NOT NULL REFERENCES "shops"("id"),
	"output" jsonb NOT NULL,
	"features" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"feature_versions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"quality" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"data_through" timestamp with time zone NOT NULL,
	"horizon_at" timestamp with time zone,
	"outcome" jsonb,
	"outcome_at" timestamp with time zone,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intelligence_predictions_mode_chk" CHECK ("mode" in ('active','shadow')),
	CONSTRAINT "intelligence_predictions_subject_chk" CHECK ("subject_type" in ('shop','customer_account'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "intelligence_predictions_uq" ON "intelligence_predictions" USING btree ("model_id","model_version","subject_type","subject_id","data_through");--> statement-breakpoint
CREATE INDEX "intelligence_predictions_shop_idx" ON "intelligence_predictions" USING btree ("shop_id","model_id","data_through");--> statement-breakpoint
CREATE INDEX "intelligence_predictions_model_idx" ON "intelligence_predictions" USING btree ("model_id","model_version","data_through");--> statement-breakpoint
CREATE INDEX "intelligence_predictions_open_outcome_idx" ON "intelligence_predictions" USING btree ("horizon_at") WHERE "outcome" IS NULL AND "horizon_at" IS NOT NULL;--> statement-breakpoint
-- A prediction is evidence of what a model said: only its outcome may be filled in, once.
CREATE FUNCTION kredi_prediction_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.outcome IS NOT NULL
     OR NEW.model_id <> OLD.model_id OR NEW.model_version <> OLD.model_version OR NEW.mode <> OLD.mode
     OR NEW.subject_type <> OLD.subject_type OR NEW.subject_id <> OLD.subject_id OR NEW.shop_id <> OLD.shop_id
     OR NEW.output <> OLD.output OR NEW.features <> OLD.features OR NEW.feature_versions <> OLD.feature_versions
     OR NEW.quality <> OLD.quality OR NEW.data_through <> OLD.data_through
     OR NEW.horizon_at IS DISTINCT FROM OLD.horizon_at OR NEW.generated_at <> OLD.generated_at THEN
    RAISE EXCEPTION 'KREDI_IMMUTABLE: a prediction can only receive its outcome, once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER intelligence_predictions_guard BEFORE UPDATE ON "intelligence_predictions" FOR EACH ROW EXECUTE FUNCTION kredi_prediction_guard();--> statement-breakpoint

-- ---------------------------------------------------------------- feedback (never touches the record it is about)
CREATE TABLE "intelligence_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"verdict" text NOT NULL,
	"note" text,
	"model_id" text,
	"model_version" text,
	"user_id" uuid NOT NULL REFERENCES "users"("id"),
	"shop_id" uuid REFERENCES "shops"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intelligence_feedback_subject_chk" CHECK ("subject_type" in ('prediction','insight','assistant','reconciliation_suggestion')),
	CONSTRAINT "intelligence_feedback_verdict_chk" CHECK ("verdict" in ('correct','incorrect','not_useful','false_positive','missing_context'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "intelligence_feedback_once_uq" ON "intelligence_feedback" USING btree ("subject_type","subject_id","user_id");--> statement-breakpoint
CREATE INDEX "intelligence_feedback_model_idx" ON "intelligence_feedback" USING btree ("model_id","model_version");--> statement-breakpoint

-- ---------------------------------------------------------------- AI usage: which prompt version answered
ALTER TABLE "ai_usage_events" ADD COLUMN "prompt_version" text;
