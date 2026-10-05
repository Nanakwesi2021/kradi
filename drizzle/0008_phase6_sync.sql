CREATE TABLE "sync_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_id" text NOT NULL,
	"shop_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"app_version" text,
	"protocol_version" integer NOT NULL,
	"local_schema_version" integer,
	"queue_size" integer DEFAULT 0 NOT NULL,
	"oldest_pending_at" timestamp with time zone,
	"sync_requests" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_sync_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sync_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" text,
	"operation_id" text NOT NULL,
	"kind" text NOT NULL,
	"payload_hash" text NOT NULL,
	"status" text NOT NULL,
	"error_code" text,
	"result" jsonb,
	"protocol_version" integer NOT NULL,
	"client_recorded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"receive_count" integer DEFAULT 1 NOT NULL,
	"mismatch_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "sync_operations_status_chk" CHECK ("sync_operations"."status" in ('applied', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "customer_accounts" ADD COLUMN "client_operation_id" text;--> statement-breakpoint
ALTER TABLE "sync_devices" ADD CONSTRAINT "sync_devices_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_devices" ADD CONSTRAINT "sync_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_operations" ADD CONSTRAINT "sync_operations_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_operations" ADD CONSTRAINT "sync_operations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sync_devices_device_user_shop_uq" ON "sync_devices" USING btree ("device_id","user_id","shop_id");--> statement-breakpoint
CREATE INDEX "sync_devices_shop_idx" ON "sync_devices" USING btree ("shop_id","last_seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sync_operations_shop_op_uq" ON "sync_operations" USING btree ("shop_id","operation_id");--> statement-breakpoint
CREATE INDEX "sync_operations_received_idx" ON "sync_operations" USING btree ("last_received_at");--> statement-breakpoint
CREATE INDEX "sync_operations_status_idx" ON "sync_operations" USING btree ("status","last_received_at");--> statement-breakpoint
CREATE INDEX "sync_operations_device_idx" ON "sync_operations" USING btree ("device_id");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_shop_client_op_uq" ON "customer_accounts" USING btree ("shop_id","client_operation_id");