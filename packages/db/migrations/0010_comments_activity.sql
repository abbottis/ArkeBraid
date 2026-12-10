CREATE TABLE "comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"question_id" uuid,
	"author_id" uuid NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comments_target_shape" CHECK (("comments"."task_id" is null) <> ("comments"."question_id" is null)),
	CONSTRAINT "comments_text_valid" CHECK ("comments"."text" ~ '[^[:space:]]' and char_length("comments"."text") <= 20000)
);
--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_workspace_project_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_workspace_project_question_fk" FOREIGN KEY ("workspace_id","project_id","question_id") REFERENCES "public"."questions"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_workspace_author_fk" FOREIGN KEY ("workspace_id","author_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comments_task_order_idx" ON "comments" USING btree ("workspace_id","project_id","task_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "comments"."task_id" is not null;--> statement-breakpoint
CREATE INDEX "comments_question_order_idx" ON "comments" USING btree ("workspace_id","project_id","question_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "comments"."question_id" is not null;--> statement-breakpoint
CREATE INDEX "activity_log_workspace_project_timeline_idx" ON "activity_log" USING btree ("workspace_id",(case when left("event", 8) = 'project_' then "subject_id"::text else left("metadata"->>'project_id', 37) end),"created_at" DESC NULLS LAST,"id" DESC NULLS LAST);
--> statement-breakpoint
CREATE TRIGGER comments_reject_update_delete
BEFORE UPDATE OR DELETE ON public.comments
FOR EACH ROW
EXECUTE FUNCTION public.reject_collaboration_history_mutation();
--> statement-breakpoint
CREATE TRIGGER comments_reject_truncate
BEFORE TRUNCATE ON public.comments
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_collaboration_history_mutation();
