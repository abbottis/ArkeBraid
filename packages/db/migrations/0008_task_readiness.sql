CREATE TABLE "manual_blockers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"set_by_id" uuid NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cleared_by_id" uuid,
	"cleared_at" timestamp with time zone,
	CONSTRAINT "manual_blockers_reason_valid" CHECK (char_length("manual_blockers"."reason") between 1 and 1000 and "manual_blockers"."reason" ~ '[^[:space:]]'),
	CONSTRAINT "manual_blockers_clear_pair" CHECK (("manual_blockers"."cleared_at" is null) = ("manual_blockers"."cleared_by_id" is null))
);
--> statement-breakpoint
CREATE TABLE "task_dependencies" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"prerequisite_task_id" uuid NOT NULL,
	"dependent_task_id" uuid NOT NULL,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_dependencies_pair_pk" PRIMARY KEY("workspace_id","project_id","dependent_task_id","prerequisite_task_id"),
	CONSTRAINT "task_dependencies_not_self" CHECK ("task_dependencies"."prerequisite_task_id" <> "task_dependencies"."dependent_task_id")
);
--> statement-breakpoint
ALTER TABLE "manual_blockers" ADD CONSTRAINT "manual_blockers_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_blockers" ADD CONSTRAINT "manual_blockers_set_author_fk" FOREIGN KEY ("workspace_id","set_by_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_blockers" ADD CONSTRAINT "manual_blockers_clear_author_fk" FOREIGN KEY ("workspace_id","cleared_by_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_prerequisite_fk" FOREIGN KEY ("workspace_id","project_id","prerequisite_task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_dependent_fk" FOREIGN KEY ("workspace_id","project_id","dependent_task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_creator_fk" FOREIGN KEY ("workspace_id","created_by_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "manual_blockers_task_history_idx" ON "manual_blockers" USING btree ("workspace_id","project_id","task_id","set_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "manual_blockers_one_active_per_task" ON "manual_blockers" USING btree ("workspace_id","project_id","task_id") WHERE "manual_blockers"."cleared_at" is null;--> statement-breakpoint
CREATE INDEX "task_dependencies_prerequisite_idx" ON "task_dependencies" USING btree ("workspace_id","project_id","prerequisite_task_id","dependent_task_id");