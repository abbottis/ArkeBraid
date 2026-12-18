CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"endpoint_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_token" uuid,
	"lease_owner" varchar(64),
	"lease_until" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"next_attempt_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"last_http_status" integer,
	"last_error_code" varchar(64),
	"last_error_message" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_deliveries_state_valid" CHECK ("webhook_deliveries"."state" in ('pending', 'processing', 'sent', 'failed', 'dead_letter')),
	CONSTRAINT "webhook_deliveries_payload_object" CHECK (jsonb_typeof("webhook_deliveries"."payload") = 'object'),
	CONSTRAINT "webhook_deliveries_attempts_bounded" CHECK ("webhook_deliveries"."attempts" between 0 and 255),
	CONSTRAINT "webhook_deliveries_lease_shape" CHECK ((
        "webhook_deliveries"."state" = 'processing'
        and "webhook_deliveries"."lease_token" is not null
        and "webhook_deliveries"."lease_owner" is not null
        and "webhook_deliveries"."lease_until" is not null
      ) or (
        "webhook_deliveries"."state" <> 'processing'
        and "webhook_deliveries"."lease_token" is null
        and "webhook_deliveries"."lease_owner" is null
        and "webhook_deliveries"."lease_until" is null
      )),
	CONSTRAINT "webhook_deliveries_sent_shape" CHECK ((
        "webhook_deliveries"."state" = 'sent' and "webhook_deliveries"."sent_at" is not null
      ) or (
        "webhook_deliveries"."state" <> 'sent' and "webhook_deliveries"."sent_at" is null
      ))
);
--> statement-breakpoint
CREATE TABLE "webhook_endpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"secret_prefix" varchar(16) NOT NULL,
	"previous_secret_ciphertext" text,
	"previous_secret_expires_at" timestamp with time zone,
	"event_types" text[] NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_endpoints_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "webhook_endpoints_name_valid" CHECK (char_length("webhook_endpoints"."name") between 1 and 100 and "webhook_endpoints"."name" ~ '[^[:space:]]'),
	CONSTRAINT "webhook_endpoints_url_valid" CHECK (char_length("webhook_endpoints"."url") between 10 and 2048 and "webhook_endpoints"."url" ~ '^https://[^[:space:]/@]+(/.*)?$'),
	CONSTRAINT "webhook_endpoints_events_nonempty" CHECK (cardinality("webhook_endpoints"."event_types") between 1 and 32 and array_position("webhook_endpoints"."event_types", null) is null),
	CONSTRAINT "webhook_endpoints_version_positive" CHECK ("webhook_endpoints"."version" > 0),
	CONSTRAINT "webhook_endpoints_prev_secret_pair" CHECK (("webhook_endpoints"."previous_secret_ciphertext" is null) = ("webhook_endpoints"."previous_secret_expires_at" is null))
);
--> statement-breakpoint
ALTER TABLE "idempotency_records" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_workspace_endpoint_fk" FOREIGN KEY ("workspace_id","endpoint_id") REFERENCES "public"."webhook_endpoints"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_workspace_creator_fk" FOREIGN KEY ("workspace_id","created_by_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "webhook_deliveries_claim_idx" ON "webhook_deliveries" USING btree ("state","next_attempt_at","created_at","id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_endpoint_order_idx" ON "webhook_deliveries" USING btree ("workspace_id","endpoint_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "webhook_endpoints_workspace_project_idx" ON "webhook_endpoints" USING btree ("workspace_id","project_id","enabled");