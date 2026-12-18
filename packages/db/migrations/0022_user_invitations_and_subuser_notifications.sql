CREATE TABLE "notification_channel_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"destination" text NOT NULL,
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_channel_challenges_channel_valid" CHECK ("notification_channel_challenges"."channel" in ('email', 'telegram')),
	CONSTRAINT "notification_channel_challenges_code_hash_valid" CHECK ("notification_channel_challenges"."code_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "notification_channel_challenges_attempts_nonnegative" CHECK ("notification_channel_challenges"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "user_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"login" text NOT NULL,
	"display_name" text NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by_id" uuid NOT NULL,
	"project_id" uuid,
	"project_role" text,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_principal_id" uuid,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_invitations_login_valid" CHECK (char_length("user_invitations"."login") between 1 and 128 and "user_invitations"."login" ~ '[^[:space:]]'),
	CONSTRAINT "user_invitations_display_name_valid" CHECK (char_length("user_invitations"."display_name") between 1 and 200 and "user_invitations"."display_name" ~ '[^[:space:]]'),
	CONSTRAINT "user_invitations_token_hash_valid" CHECK ("user_invitations"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "user_invitations_project_role_pair" CHECK (("user_invitations"."project_id" is null) = ("user_invitations"."project_role" is null)),
	CONSTRAINT "user_invitations_project_role_valid" CHECK ("user_invitations"."project_role" is null or "user_invitations"."project_role" in ('viewer', 'contributor', 'maintainer')),
	CONSTRAINT "user_invitations_accept_revoke_exclusive" CHECK ("user_invitations"."accepted_at" is null or "user_invitations"."revoked_at" is null)
);
--> statement-breakpoint
ALTER TABLE "notification_channel_challenges" ADD CONSTRAINT "notification_channel_challenges_workspace_member_fk" FOREIGN KEY ("workspace_id","principal_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_invitations" ADD CONSTRAINT "user_invitations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_invitations" ADD CONSTRAINT "user_invitations_workspace_inviter_fk" FOREIGN KEY ("workspace_id","invited_by_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_invitations" ADD CONSTRAINT "user_invitations_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_invitations" ADD CONSTRAINT "user_invitations_workspace_accepted_principal_fk" FOREIGN KEY ("workspace_id","accepted_principal_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_channel_challenges_open_unique" ON "notification_channel_challenges" USING btree ("workspace_id","principal_id","channel") WHERE "notification_channel_challenges"."consumed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "user_invitations_token_hash_unique" ON "user_invitations" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "user_invitations_open_login_unique" ON "user_invitations" USING btree ("workspace_id",lower("login")) WHERE "user_invitations"."accepted_at" is null and "user_invitations"."revoked_at" is null;