CREATE TABLE "project_view_preferences" (
	"workspace_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"surface" text DEFAULT 'list' NOT NULL,
	"list_mode" text DEFAULT 'tree' NOT NULL,
	"board_order" text DEFAULT 'manual' NOT NULL,
	"expanded_task_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "project_view_preferences_pk" PRIMARY KEY("workspace_id","principal_id","project_id"),
	CONSTRAINT "project_view_preferences_surface_valid" CHECK ("project_view_preferences"."surface" in ('list', 'board')),
	CONSTRAINT "project_view_preferences_list_mode_valid" CHECK ("project_view_preferences"."list_mode" in ('tree', 'flat')),
	CONSTRAINT "project_view_preferences_board_order_valid" CHECK ("project_view_preferences"."board_order" in ('manual', 'priority')),
	CONSTRAINT "project_view_preferences_expanded_tasks_valid" CHECK (cardinality("project_view_preferences"."expanded_task_ids") <= 500 and array_position("project_view_preferences"."expanded_task_ids", null) is null),
	CONSTRAINT "project_view_preferences_version_positive" CHECK ("project_view_preferences"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "project_view_preferences" ADD CONSTRAINT "project_view_preferences_workspace_membership_fk" FOREIGN KEY ("workspace_id","principal_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_view_preferences" ADD CONSTRAINT "project_view_preferences_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;