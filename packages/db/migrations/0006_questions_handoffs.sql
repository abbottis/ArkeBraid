CREATE FUNCTION public.question_choices_valid(input_values jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $function$
DECLARE
  item jsonb;
  item_text text;
  seen jsonb := '[]'::jsonb;
BEGIN
  IF jsonb_typeof(input_values) <> 'array' THEN
    RETURN false;
  END IF;
  IF jsonb_array_length(input_values) > 20 THEN
    RETURN false;
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(input_values) LOOP
    IF jsonb_typeof(item) <> 'string' THEN
      RETURN false;
    END IF;
    item_text := item #>> '{}';
    IF item_text !~ '[^[:space:]]' OR char_length(item_text) > 200
      OR seen @> jsonb_build_array(item) THEN
      RETURN false;
    END IF;
    seen := seen || jsonb_build_array(item);
  END LOOP;
  RETURN true;
END;
$function$;
--> statement-breakpoint
CREATE TABLE "answer_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"question_version" integer NOT NULL,
	"author_id" uuid NOT NULL,
	"answer" text DEFAULT '' NOT NULL,
	"choice" integer,
	"choice_text" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_revisions_question_revision_unique" UNIQUE("question_id","revision"),
	CONSTRAINT "answer_revisions_question_version_unique" UNIQUE("question_id","question_version"),
	CONSTRAINT "answer_revisions_versions_valid" CHECK ("answer_revisions"."revision" > 0 and "answer_revisions"."question_version" > "answer_revisions"."revision"),
	CONSTRAINT "answer_revisions_answer_bounded" CHECK (char_length("answer_revisions"."answer") <= 20000),
	CONSTRAINT "answer_revisions_choice_shape" CHECK ((
      "answer_revisions"."choice" is null and "answer_revisions"."choice_text" is null and "answer_revisions"."answer" ~ '[^[:space:]]'
    ) or (
      "answer_revisions"."choice" is not null and "answer_revisions"."choice" >= 0 and "answer_revisions"."choice" < 20 and "answer_revisions"."choice_text" is not null
      and "answer_revisions"."choice_text" ~ '[^[:space:]]' and char_length("answer_revisions"."choice_text") <= 200
    ))
);
--> statement-breakpoint
CREATE TABLE "notification_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"notification_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"locale" text NOT NULL,
	"template_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_deliveries_notification_channel_unique" UNIQUE("notification_id","channel"),
	CONSTRAINT "notification_deliveries_channel_valid" CHECK ("notification_deliveries"."channel" in ('email', 'telegram')),
	CONSTRAINT "notification_deliveries_state_valid" CHECK ("notification_deliveries"."state" = 'pending'),
	CONSTRAINT "notification_deliveries_locale_valid" CHECK ("notification_deliveries"."locale" in ('en', 'de', 'es', 'fr')),
	CONSTRAINT "notification_deliveries_template_version_positive" CHECK ("notification_deliveries"."template_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"task_id" uuid,
	"recipient_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"event" text NOT NULL,
	"question_version" integer NOT NULL,
	"locale" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "notifications_workspace_project_id_unique" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "notifications_source_recipient_unique" UNIQUE("question_id","question_version","event","recipient_id"),
	CONSTRAINT "notifications_event_valid" CHECK ("notifications"."event" in ('question_created', 'question_reopened', 'question_reassigned', 'question_answered')),
	CONSTRAINT "notifications_question_version_positive" CHECK ("notifications"."question_version" > 0),
	CONSTRAINT "notifications_locale_valid" CHECK ("notifications"."locale" in ('en', 'de', 'es', 'fr')),
	CONSTRAINT "notifications_not_self" CHECK ("notifications"."recipient_id" <> "notifications"."actor_id")
);
--> statement-breakpoint
CREATE TABLE "question_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"question_version" integer NOT NULL,
	"event" text NOT NULL,
	"author_id" uuid NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"state" text NOT NULL,
	"addressee_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "question_events_question_version_unique" UNIQUE("question_id","question_version"),
	CONSTRAINT "question_events_version_positive" CHECK ("question_events"."question_version" > 0),
	CONSTRAINT "question_events_state_valid" CHECK ("question_events"."state" in ('open', 'answered', 'withdrawn')),
	CONSTRAINT "question_events_reason_bounded" CHECK (char_length("question_events"."reason") <= 1000),
	CONSTRAINT "question_events_shape" CHECK ((
      "question_events"."event" = 'created' and "question_events"."question_version" = 1 and "question_events"."state" = 'open' and "question_events"."reason" = ''
    ) or (
      "question_events"."event" in ('answered', 'revised') and "question_events"."state" = 'answered' and "question_events"."reason" = ''
    ) or (
      "question_events"."event" = 'withdrawn' and "question_events"."state" = 'withdrawn' and "question_events"."reason" ~ '[^[:space:]]'
    ) or (
      "question_events"."event" = 'reopened' and "question_events"."state" = 'open' and "question_events"."reason" ~ '[^[:space:]]'
    ) or (
      "question_events"."event" = 'reassigned' and "question_events"."reason" ~ '[^[:space:]]'
    ))
);
--> statement-breakpoint
CREATE TABLE "questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"requester_id" uuid NOT NULL,
	"addressee_id" uuid NOT NULL,
	"text" text NOT NULL,
	"choices" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"blocking" boolean DEFAULT false NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"answer_revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "questions_workspace_project_id_unique" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "questions_workspace_project_task_id_unique" UNIQUE("workspace_id","project_id","task_id","id"),
	CONSTRAINT "questions_text_valid" CHECK ("questions"."text" ~ '[^[:space:]]' and char_length("questions"."text") <= 20000),
	CONSTRAINT "questions_choices_valid" CHECK (public.question_choices_valid("questions"."choices")),
	CONSTRAINT "questions_blocking_task_required" CHECK (not "questions"."blocking" or "questions"."task_id" is not null),
	CONSTRAINT "questions_state_valid" CHECK ("questions"."state" in ('open', 'answered', 'withdrawn')),
	CONSTRAINT "questions_versions_valid" CHECK ("questions"."version" > 0 and "questions"."answer_revision" >= 0 and "questions"."answer_revision" < "questions"."version"),
	CONSTRAINT "questions_answered_revision_required" CHECK ("questions"."state" <> 'answered' or "questions"."answer_revision" > 0)
);
--> statement-breakpoint
CREATE TABLE "task_progress" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"question_id" uuid,
	"released" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_progress_note_bounded" CHECK (char_length("task_progress"."note") <= 20000),
	CONSTRAINT "task_progress_kind_shape" CHECK ((
      "task_progress"."kind" = 'result' and "task_progress"."note" ~ '[^[:space:]]' and "task_progress"."question_id" is null and not "task_progress"."released"
    ) or (
      "task_progress"."kind" = 'handoff' and ("task_progress"."note" ~ '[^[:space:]]' or "task_progress"."question_id" is not null)
    ))
);
--> statement-breakpoint
ALTER TABLE "answer_revisions" ADD CONSTRAINT "answer_revisions_workspace_project_question_fk" FOREIGN KEY ("workspace_id","project_id","question_id") REFERENCES "public"."questions"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_revisions" ADD CONSTRAINT "answer_revisions_workspace_author_fk" FOREIGN KEY ("workspace_id","author_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_workspace_project_notification_fk" FOREIGN KEY ("workspace_id","project_id","notification_id") REFERENCES "public"."notifications"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspace_project_question_fk" FOREIGN KEY ("workspace_id","project_id","question_id") REFERENCES "public"."questions"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspace_project_task_question_fk" FOREIGN KEY ("workspace_id","project_id","task_id","question_id") REFERENCES "public"."questions"("workspace_id","project_id","task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspace_recipient_fk" FOREIGN KEY ("workspace_id","recipient_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspace_actor_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_events" ADD CONSTRAINT "question_events_workspace_project_question_fk" FOREIGN KEY ("workspace_id","project_id","question_id") REFERENCES "public"."questions"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_events" ADD CONSTRAINT "question_events_workspace_author_fk" FOREIGN KEY ("workspace_id","author_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_events" ADD CONSTRAINT "question_events_workspace_addressee_fk" FOREIGN KEY ("workspace_id","addressee_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "questions" ADD CONSTRAINT "questions_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "questions" ADD CONSTRAINT "questions_workspace_project_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "questions" ADD CONSTRAINT "questions_workspace_requester_fk" FOREIGN KEY ("workspace_id","requester_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "questions" ADD CONSTRAINT "questions_workspace_addressee_fk" FOREIGN KEY ("workspace_id","addressee_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_progress" ADD CONSTRAINT "task_progress_workspace_project_task_generation_fk" FOREIGN KEY ("workspace_id","project_id","task_id","generation") REFERENCES "public"."claims"("workspace_id","project_id","task_id","generation") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_progress" ADD CONSTRAINT "task_progress_workspace_author_fk" FOREIGN KEY ("workspace_id","author_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_progress" ADD CONSTRAINT "task_progress_workspace_project_task_question_fk" FOREIGN KEY ("workspace_id","project_id","task_id","question_id") REFERENCES "public"."questions"("workspace_id","project_id","task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "answer_revisions_question_order_idx" ON "answer_revisions" USING btree ("workspace_id","project_id","question_id","revision");--> statement-breakpoint
CREATE INDEX "notification_deliveries_pending_idx" ON "notification_deliveries" USING btree ("workspace_id","state","created_at","id");--> statement-breakpoint
CREATE INDEX "notifications_recipient_order_idx" ON "notifications" USING btree ("workspace_id","recipient_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "question_events_question_order_idx" ON "question_events" USING btree ("workspace_id","project_id","question_id","question_version");--> statement-breakpoint
CREATE INDEX "questions_project_order_idx" ON "questions" USING btree ("workspace_id","project_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "questions_addressee_state_idx" ON "questions" USING btree ("workspace_id","project_id","addressee_id","state","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "questions_task_blocker_idx" ON "questions" USING btree ("workspace_id","project_id","task_id") WHERE "questions"."blocking" and "questions"."state" = 'open';--> statement-breakpoint
CREATE INDEX "task_progress_task_order_idx" ON "task_progress" USING btree ("workspace_id","project_id","task_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);
--> statement-breakpoint
CREATE FUNCTION public.reject_collaboration_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = 'Collaboration history is append-only.';
END;
$function$;
--> statement-breakpoint
CREATE TRIGGER answer_revisions_reject_update_delete
BEFORE UPDATE OR DELETE ON public.answer_revisions
FOR EACH ROW
EXECUTE FUNCTION public.reject_collaboration_history_mutation();
--> statement-breakpoint
CREATE TRIGGER answer_revisions_reject_truncate
BEFORE TRUNCATE ON public.answer_revisions
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_collaboration_history_mutation();
--> statement-breakpoint
CREATE TRIGGER question_events_reject_update_delete
BEFORE UPDATE OR DELETE ON public.question_events
FOR EACH ROW
EXECUTE FUNCTION public.reject_collaboration_history_mutation();
--> statement-breakpoint
CREATE TRIGGER question_events_reject_truncate
BEFORE TRUNCATE ON public.question_events
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_collaboration_history_mutation();
--> statement-breakpoint
CREATE TRIGGER task_progress_reject_update_delete
BEFORE UPDATE OR DELETE ON public.task_progress
FOR EACH ROW
EXECUTE FUNCTION public.reject_collaboration_history_mutation();
--> statement-breakpoint
CREATE TRIGGER task_progress_reject_truncate
BEFORE TRUNCATE ON public.task_progress
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_collaboration_history_mutation();
