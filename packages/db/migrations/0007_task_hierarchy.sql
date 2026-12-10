ALTER TABLE "task_completions" ALTER COLUMN "generation" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "task_completions" ADD CONSTRAINT "task_completions_workspace_project_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_workspace_project_parent_fk" FOREIGN KEY ("workspace_id","project_id","parent_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tasks_project_parent_idx" ON "tasks" USING btree ("workspace_id","project_id","parent_id","trashed_at");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_parent_not_self" CHECK ("tasks"."parent_id" <> "tasks"."id");