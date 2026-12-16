ALTER TABLE "task_progress" DROP CONSTRAINT "task_progress_kind_shape";--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "acknowledged_handoff_id" uuid;--> statement-breakpoint
ALTER TABLE "task_progress" ADD COLUMN "handoff_receipt" jsonb;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_acknowledged_handoff_fk" FOREIGN KEY ("workspace_id","project_id","task_id","acknowledged_handoff_id") REFERENCES "public"."task_progress"("workspace_id","project_id","task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_log_workspace_task_timeline_idx" ON "activity_log" USING btree ("workspace_id",left("metadata"->>'project_id', 37),(case when left("event", 5) = 'task_' then "subject_id"::text else left("metadata"->>'task_id', 37) end),"created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "task_progress" ADD CONSTRAINT "task_progress_workspace_project_task_id_unique" UNIQUE("workspace_id","project_id","task_id","id");--> statement-breakpoint
ALTER TABLE "task_progress" ADD CONSTRAINT "task_progress_handoff_receipt_shape" CHECK ("task_progress"."handoff_receipt" is null or ("task_progress"."kind" = 'handoff' and jsonb_typeof("task_progress"."handoff_receipt") = 'object'));--> statement-breakpoint
ALTER TABLE "task_progress" ADD CONSTRAINT "task_progress_kind_shape" CHECK ((
      "task_progress"."kind" = 'result' and "task_progress"."note" ~ '[^[:space:]]' and "task_progress"."question_id" is null and not "task_progress"."released"
    ) or (
      "task_progress"."kind" = 'handoff' and ("task_progress"."note" ~ '[^[:space:]]' or "task_progress"."question_id" is not null or "task_progress"."handoff_receipt" is not null)
    ));