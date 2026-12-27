CREATE TABLE "project_milestones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"target_date" date,
	"state" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"archived_by_id" uuid,
	CONSTRAINT "project_milestones_workspace_project_id_unique" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "project_milestones_state_valid" CHECK ("project_milestones"."state" in ('active', 'archived')),
	CONSTRAINT "project_milestones_version_positive" CHECK ("project_milestones"."version" > 0),
	CONSTRAINT "project_milestones_name_bounded" CHECK (octet_length("project_milestones"."name") between 1 and 800),
	CONSTRAINT "project_milestones_description_bounded" CHECK (octet_length("project_milestones"."description") between 0 and 8000),
	CONSTRAINT "project_milestones_target_date_range" CHECK ("project_milestones"."target_date" is null or ("project_milestones"."target_date" >= date '0001-01-01' and "project_milestones"."target_date" <= date '9999-12-31')),
	CONSTRAINT "project_milestones_archived_shape" CHECK (("project_milestones"."state" = 'active' and "project_milestones"."archived_at" is null and "project_milestones"."archived_by_id" is null)
        or ("project_milestones"."state" = 'archived' and "project_milestones"."archived_at" is not null and "project_milestones"."archived_by_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "task_milestone_links" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"milestone_id" uuid NOT NULL,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_milestone_links_task_pk" PRIMARY KEY("workspace_id","project_id","task_id")
);
--> statement-breakpoint
ALTER TABLE "project_milestones" ADD CONSTRAINT "project_milestones_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_milestones" ADD CONSTRAINT "project_milestones_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_milestones" ADD CONSTRAINT "project_milestones_creator_membership_fk" FOREIGN KEY ("workspace_id","created_by_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_milestones" ADD CONSTRAINT "project_milestones_archiver_membership_fk" FOREIGN KEY ("workspace_id","archived_by_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_milestone_links" ADD CONSTRAINT "task_milestone_links_milestone_fk" FOREIGN KEY ("workspace_id","project_id","milestone_id") REFERENCES "public"."project_milestones"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_milestone_links" ADD CONSTRAINT "task_milestone_links_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_milestone_links" ADD CONSTRAINT "task_milestone_links_creator_membership_fk" FOREIGN KEY ("workspace_id","created_by_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_milestones_workspace_project_keyset_idx" ON "project_milestones" USING btree ("workspace_id","project_id","state","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "task_milestone_links_project_milestone_idx" ON "task_milestone_links" USING btree ("workspace_id","project_id","milestone_id","task_id");