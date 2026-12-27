CREATE TABLE "reminder_occurrences" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"task_id" uuid,
	"question_id" uuid,
	"review_request_id" uuid,
	"claim_generation" uuid,
	"source_version" integer,
	"local_date" date NOT NULL,
	"notification_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_occurrences_identity_pk" PRIMARY KEY("workspace_id","project_id","recipient_id","kind","subject_id","local_date"),
	CONSTRAINT "reminder_occurrences_kind_valid" CHECK ("reminder_occurrences"."kind" in ('due_tasks', 'unanswered_questions', 'review_pending', 'stale_progress')),
	CONSTRAINT "reminder_occurrences_subject_shape" CHECK ((
        ("reminder_occurrences"."kind" = 'due_tasks' and "reminder_occurrences"."subject_id" = "reminder_occurrences"."task_id")
        or ("reminder_occurrences"."kind" = 'unanswered_questions' and "reminder_occurrences"."subject_id" = "reminder_occurrences"."question_id")
        or ("reminder_occurrences"."kind" = 'review_pending' and "reminder_occurrences"."subject_id" = "reminder_occurrences"."review_request_id")
        or ("reminder_occurrences"."kind" = 'stale_progress' and "reminder_occurrences"."subject_id" = "reminder_occurrences"."claim_generation")
      )),
	CONSTRAINT "reminder_occurrences_link_shape" CHECK ((
        (
          "reminder_occurrences"."kind" = 'due_tasks'
          and "reminder_occurrences"."task_id" is not null and "reminder_occurrences"."question_id" is null
          and "reminder_occurrences"."review_request_id" is null and "reminder_occurrences"."claim_generation" is null
        )
        or
        (
          "reminder_occurrences"."kind" = 'unanswered_questions'
          and "reminder_occurrences"."question_id" is not null and "reminder_occurrences"."task_id" is null
          and "reminder_occurrences"."review_request_id" is null and "reminder_occurrences"."claim_generation" is null
        )
        or
        (
          "reminder_occurrences"."kind" = 'review_pending'
          and "reminder_occurrences"."task_id" is not null and "reminder_occurrences"."review_request_id" is not null
          and "reminder_occurrences"."question_id" is null and "reminder_occurrences"."claim_generation" is null
        )
        or
        (
          "reminder_occurrences"."kind" = 'stale_progress'
          and "reminder_occurrences"."task_id" is not null and "reminder_occurrences"."claim_generation" is not null
          and "reminder_occurrences"."question_id" is null and "reminder_occurrences"."review_request_id" is null
        )
      )),
	CONSTRAINT "reminder_occurrences_version_shape" CHECK ((
        ("reminder_occurrences"."kind" = 'stale_progress' and "reminder_occurrences"."source_version" is null)
        or
        ("reminder_occurrences"."kind" <> 'stale_progress' and "reminder_occurrences"."source_version" is not null and "reminder_occurrences"."source_version" > 0)
      ))
);
--> statement-breakpoint
CREATE TABLE "reminder_preferences" (
	"workspace_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"due_tasks" boolean DEFAULT false NOT NULL,
	"unanswered_questions" boolean DEFAULT false NOT NULL,
	"review_pending" boolean DEFAULT false NOT NULL,
	"stale_progress" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_preferences_workspace_id_principal_id_pk" PRIMARY KEY("workspace_id","principal_id"),
	CONSTRAINT "reminder_preferences_version_positive" CHECK ("reminder_preferences"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_source_recipient_unique";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_task_source_recipient_unique";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_event_source_shape";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_not_self";--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "actor_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "reminder_occurrences" ADD CONSTRAINT "reminder_occurrences_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_occurrences" ADD CONSTRAINT "reminder_occurrences_workspace_recipient_fk" FOREIGN KEY ("workspace_id","recipient_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_occurrences" ADD CONSTRAINT "reminder_occurrences_workspace_project_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_occurrences" ADD CONSTRAINT "reminder_occurrences_workspace_project_question_fk" FOREIGN KEY ("workspace_id","project_id","question_id") REFERENCES "public"."questions"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_occurrences" ADD CONSTRAINT "reminder_occurrences_workspace_project_task_review_fk" FOREIGN KEY ("workspace_id","project_id","task_id","review_request_id") REFERENCES "public"."task_reviews"("workspace_id","project_id","task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_occurrences" ADD CONSTRAINT "reminder_occurrences_workspace_project_task_claim_fk" FOREIGN KEY ("workspace_id","project_id","task_id","claim_generation") REFERENCES "public"."claims"("workspace_id","project_id","task_id","generation") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Reconciled ordering: the composite notification link below needs its
-- referenced unique key to exist before the foreign key is added.
CREATE UNIQUE INDEX "notifications_workspace_project_recipient_id_unique" ON "notifications" USING btree ("workspace_id","project_id","recipient_id","id");--> statement-breakpoint
ALTER TABLE "reminder_occurrences" ADD CONSTRAINT "reminder_occurrences_workspace_project_recipient_notification_fk" FOREIGN KEY ("workspace_id","project_id","recipient_id","notification_id") REFERENCES "public"."notifications"("workspace_id","project_id","recipient_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_preferences" ADD CONSTRAINT "reminder_preferences_workspace_membership_fk" FOREIGN KEY ("workspace_id","principal_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_occurrences_notification_unique" ON "reminder_occurrences" USING btree ("notification_id") WHERE "reminder_occurrences"."notification_id" is not null;--> statement-breakpoint
CREATE INDEX "reminder_occurrences_recipient_date_idx" ON "reminder_occurrences" USING btree ("workspace_id","recipient_id","local_date","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_source_recipient_unique" ON "notifications" USING btree ("question_id","question_version","event","recipient_id") WHERE "notifications"."event" not in ('task_due_reminder', 'question_unanswered_reminder', 'task_review_pending_reminder', 'task_progress_stale_reminder');--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_task_source_recipient_unique" ON "notifications" USING btree ("task_id","task_version","event","recipient_id") WHERE "notifications"."event" not in ('task_due_reminder', 'question_unanswered_reminder', 'task_review_pending_reminder', 'task_progress_stale_reminder');--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actor_shape" CHECK ((
        (
          "notifications"."event" in ('task_due_reminder', 'question_unanswered_reminder', 'task_review_pending_reminder', 'task_progress_stale_reminder')
          and "notifications"."actor_id" is null
        )
        or
        (
          "notifications"."event" not in ('task_due_reminder', 'question_unanswered_reminder', 'task_review_pending_reminder', 'task_progress_stale_reminder')
          and "notifications"."actor_id" is not null
        )
      ));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_event_source_shape" CHECK ((
        (
          "notifications"."event" in ('question_created', 'question_reopened', 'question_reassigned', 'question_answered')
          and "notifications"."question_id" is not null and "notifications"."question_version" is not null and "notifications"."question_version" > 0
          and "notifications"."task_version" is null
        )
        or
        (
          "notifications"."event" in ('task_assigned', 'task_review_requested', 'task_review_decided')
          and "notifications"."task_id" is not null and "notifications"."task_version" is not null and "notifications"."task_version" > 0
          and "notifications"."question_id" is null and "notifications"."question_version" is null
        )
        or
        (
          "notifications"."event" in ('task_due_reminder', 'task_review_pending_reminder', 'task_progress_stale_reminder')
          and "notifications"."task_id" is not null and "notifications"."task_version" is not null and "notifications"."task_version" > 0
          and "notifications"."question_id" is null and "notifications"."question_version" is null
        )
        or
        (
          "notifications"."event" = 'question_unanswered_reminder'
          and "notifications"."question_id" is not null and "notifications"."question_version" is not null and "notifications"."question_version" > 0
          and "notifications"."task_version" is null
        )
      ));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_not_self" CHECK ("notifications"."actor_id" is null or "notifications"."recipient_id" <> "notifications"."actor_id");