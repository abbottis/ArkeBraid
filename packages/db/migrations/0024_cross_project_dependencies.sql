ALTER TABLE "task_dependencies" DROP CONSTRAINT "task_dependencies_prerequisite_fk";
--> statement-breakpoint
DROP INDEX "task_dependencies_prerequisite_idx";--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD COLUMN "prerequisite_project_id" uuid;--> statement-breakpoint
UPDATE "task_dependencies" SET "prerequisite_project_id" = "project_id" WHERE "prerequisite_project_id" IS NULL;--> statement-breakpoint
ALTER TABLE "task_dependencies" ALTER COLUMN "prerequisite_project_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_prerequisite_fk" FOREIGN KEY ("workspace_id","prerequisite_project_id","prerequisite_task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_dependencies_prerequisite_idx" ON "task_dependencies" USING btree ("workspace_id","prerequisite_project_id","prerequisite_task_id","dependent_task_id");