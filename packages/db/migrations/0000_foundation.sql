CREATE TABLE "memberships" (
	"workspace_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"role" text NOT NULL,
	CONSTRAINT "memberships_workspace_id_principal_id_pk" PRIMARY KEY("workspace_id","principal_id"),
	CONSTRAINT "memberships_role_valid" CHECK ("memberships"."role" in ('owner', 'member'))
);
--> statement-breakpoint
CREATE TABLE "preferences" (
	"workspace_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"locale" text DEFAULT 'en' NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"theme" text DEFAULT 'system' NOT NULL,
	CONSTRAINT "preferences_workspace_id_principal_id_pk" PRIMARY KEY("workspace_id","principal_id"),
	CONSTRAINT "preferences_locale_valid" CHECK ("preferences"."locale" in ('en', 'de', 'es', 'fr')),
	CONSTRAINT "preferences_timezone_nonblank" CHECK ("preferences"."timezone" ~ '[^[:space:]]'),
	CONSTRAINT "preferences_theme_valid" CHECK ("preferences"."theme" in ('system', 'light', 'dark'))
);
--> statement-breakpoint
CREATE TABLE "principals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"display_name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "principals_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "principals_kind_valid" CHECK ("principals"."kind" in ('human', 'agent')),
	CONSTRAINT "principals_display_name_nonblank" CHECK ("principals"."display_name" ~ '[^[:space:]]'),
	CONSTRAINT "principals_status_valid" CHECK ("principals"."status" in ('active', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "project_access" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"level" text NOT NULL,
	"pull_enabled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "project_access_project_id_principal_id_pk" PRIMARY KEY("project_id","principal_id"),
	CONSTRAINT "project_access_level_valid" CHECK ("project_access"."level" in ('read', 'write')),
	CONSTRAINT "project_access_pull_requires_write" CHECK (not "project_access"."pull_enabled" or "project_access"."level" = 'write')
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"objective" text DEFAULT '' NOT NULL,
	"working_rules" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"repo_url" text,
	"repo_default_branch" text,
	"repo_monorepo_dir" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "projects_name_nonblank" CHECK ("projects"."name" ~ '[^[:space:]]'),
	CONSTRAINT "projects_status_valid" CHECK ("projects"."status" in ('active', 'paused', 'archived')),
	CONSTRAINT "projects_version_positive" CHECK ("projects"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspaces_name_nonblank" CHECK ("workspaces"."name" ~ '[^[:space:]]')
);
--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_workspace_principal_fk" FOREIGN KEY ("workspace_id","principal_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preferences" ADD CONSTRAINT "preferences_workspace_membership_fk" FOREIGN KEY ("workspace_id","principal_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "principals" ADD CONSTRAINT "principals_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_access" ADD CONSTRAINT "project_access_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_access" ADD CONSTRAINT "project_access_workspace_membership_fk" FOREIGN KEY ("workspace_id","principal_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_one_owner_per_workspace" ON "memberships" USING btree ("workspace_id") WHERE "memberships"."role" = 'owner';--> statement-breakpoint
CREATE INDEX "projects_workspace_status_idx" ON "projects" USING btree ("workspace_id","status");