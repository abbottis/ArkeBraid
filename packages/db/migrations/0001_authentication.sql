CREATE TABLE "activity_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid,
	"event" text NOT NULL,
	"subject_id" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_log_event_nonblank" CHECK ("activity_log"."event" ~ '[^[:space:]]'),
	CONSTRAINT "activity_log_metadata_object" CHECK (jsonb_typeof("activity_log"."metadata") = 'object')
);
--> statement-breakpoint
CREATE TABLE "auth_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"login" text,
	"secret_hash" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"issued_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_accounts_kind_valid" CHECK ("auth_accounts"."kind" in ('password', 'api_token')),
	CONSTRAINT "auth_accounts_version_positive" CHECK ("auth_accounts"."version" > 0),
	CONSTRAINT "auth_accounts_credential_shape" CHECK ((
        "auth_accounts"."kind" = 'password'
        and "auth_accounts"."login" is not null
        and "auth_accounts"."login" ~ '[^[:space:]]'
        and "auth_accounts"."secret_hash" ~ '^[$]argon2id[$]v=19[$]m=[1-9][0-9]*,t=[1-9][0-9]*,p=[1-9][0-9]*[$][A-Za-z0-9+/]+[$][A-Za-z0-9+/]+$'
        and "auth_accounts"."expires_at" is null
      ) or (
        "auth_accounts"."kind" = 'api_token'
        and "auth_accounts"."login" is null
        and "auth_accounts"."expires_at" is not null
        and "auth_accounts"."secret_hash" ~ '^[0-9a-f]{64}$'
      ))
);
--> statement-breakpoint
CREATE TABLE "auth_rate_limits" (
	"key_hash" text PRIMARY KEY NOT NULL,
	"hits" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "auth_rate_limits_key_hash_valid" CHECK ("auth_rate_limits"."key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "auth_rate_limits_hits_positive" CHECK ("auth_rate_limits"."hits" > 0)
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"session_hash" text PRIMARY KEY NOT NULL,
	"workspace_id" uuid,
	"principal_id" uuid,
	"credential_version" integer,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "sessions_hash_valid" CHECK ("sessions"."session_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "sessions_data_object" CHECK (jsonb_typeof("sessions"."data") = 'object'),
	CONSTRAINT "sessions_identity_shape" CHECK ((
        "sessions"."workspace_id" is null
        and "sessions"."principal_id" is null
        and "sessions"."credential_version" is null
      ) or (
        "sessions"."workspace_id" is not null
        and "sessions"."principal_id" is not null
        and "sessions"."credential_version" is not null
        and "sessions"."credential_version" > 0
      ))
);
--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_workspace_actor_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_accounts" ADD CONSTRAINT "auth_accounts_workspace_membership_fk" FOREIGN KEY ("workspace_id","principal_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_accounts" ADD CONSTRAINT "auth_accounts_workspace_issuer_fk" FOREIGN KEY ("workspace_id","issued_by_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_workspace_membership_fk" FOREIGN KEY ("workspace_id","principal_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_log_workspace_created_at_idx" ON "activity_log" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "auth_accounts_workspace_principal_idx" ON "auth_accounts" USING btree ("workspace_id","principal_id");--> statement-breakpoint
CREATE INDEX "auth_accounts_principal_idx" ON "auth_accounts" USING btree ("principal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "auth_accounts_password_principal_unique" ON "auth_accounts" USING btree ("principal_id") WHERE "auth_accounts"."kind" = 'password';--> statement-breakpoint
CREATE UNIQUE INDEX "auth_accounts_password_login_unique" ON "auth_accounts" USING btree (lower("login")) WHERE "auth_accounts"."kind" = 'password';--> statement-breakpoint
CREATE UNIQUE INDEX "auth_accounts_api_token_hash_unique" ON "auth_accounts" USING btree ("secret_hash") WHERE "auth_accounts"."kind" = 'api_token';--> statement-breakpoint
CREATE INDEX "auth_rate_limits_expires_at_idx" ON "auth_rate_limits" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "sessions_expires_at_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "sessions_principal_idx" ON "sessions" USING btree ("principal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "principals_workspace_agent_name_unique" ON "principals" USING btree ("workspace_id",lower("display_name")) WHERE "principals"."kind" = 'agent';