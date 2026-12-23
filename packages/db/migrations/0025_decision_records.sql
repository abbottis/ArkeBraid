CREATE TABLE "decision_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"decision_id" uuid NOT NULL,
	"event" text NOT NULL,
	"revision" integer NOT NULL,
	"state" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "decision_events_revision_positive" CHECK ("decision_events"."revision" > 0),
	CONSTRAINT "decision_events_state_valid" CHECK ("decision_events"."state" in ('proposed','accepted','rejected','superseded')),
	CONSTRAINT "decision_events_reason_bounded" CHECK (char_length("decision_events"."reason") <= 1000),
	CONSTRAINT "decision_events_metadata_object" CHECK (jsonb_typeof("decision_events"."metadata") = 'object')
);
--> statement-breakpoint
CREATE TABLE "decision_revision_links" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"decision_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"task_id" uuid NOT NULL,
	CONSTRAINT "decision_revision_links_decision_id_revision_task_id_pk" PRIMARY KEY("decision_id","revision","task_id"),
	CONSTRAINT "decision_revision_links_revision_positive" CHECK ("decision_revision_links"."revision" > 0)
);
--> statement-breakpoint
CREATE TABLE "decision_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"decision_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"origin_kind" text DEFAULT 'prose' NOT NULL,
	"origin_question_id" uuid,
	"origin_answer_revision" integer,
	"author_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "decision_revisions_workspace_project_decision_revision_unique" UNIQUE("workspace_id","project_id","decision_id","revision"),
	CONSTRAINT "decision_revisions_revision_positive" CHECK ("decision_revisions"."revision" > 0),
	CONSTRAINT "decision_revisions_title_bounded" CHECK ("decision_revisions"."title" ~ '[^[:space:]]' and char_length("decision_revisions"."title") <= 400),
	CONSTRAINT "decision_revisions_body_bounded" CHECK (char_length("decision_revisions"."body") <= 20000),
	CONSTRAINT "decision_revisions_origin_shape" CHECK ((
        "decision_revisions"."origin_kind" = 'prose' and "decision_revisions"."origin_question_id" is null and "decision_revisions"."origin_answer_revision" is null
      ) or (
        "decision_revisions"."origin_kind" = 'question' and "decision_revisions"."origin_question_id" is not null and "decision_revisions"."origin_answer_revision" is null
      ) or (
        "decision_revisions"."origin_kind" = 'answer' and "decision_revisions"."origin_question_id" is not null
        and "decision_revisions"."origin_answer_revision" is not null and "decision_revisions"."origin_answer_revision" > 0
      ))
);
--> statement-breakpoint
CREATE TABLE "decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"state" text DEFAULT 'proposed' NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"origin_kind" text DEFAULT 'prose' NOT NULL,
	"origin_question_id" uuid,
	"origin_answer_revision" integer,
	"predecessor_id" uuid,
	"successor_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "decisions_workspace_project_id_unique" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "decisions_state_valid" CHECK ("decisions"."state" in ('proposed','accepted','rejected','superseded')),
	CONSTRAINT "decisions_revision_version_positive" CHECK ("decisions"."revision" > 0 and "decisions"."version" > 0),
	CONSTRAINT "decisions_superseded_successor_shape" CHECK (("decisions"."state" = 'superseded') = ("decisions"."successor_id" is not null)),
	CONSTRAINT "decisions_no_self_reference" CHECK ("decisions"."successor_id" is null or "decisions"."successor_id" <> "decisions"."id"),
	CONSTRAINT "decisions_predecessor_shape" CHECK ("decisions"."predecessor_id" is null or ("decisions"."state" = 'accepted' or "decisions"."state" = 'superseded')),
	CONSTRAINT "decisions_title_bounded" CHECK ("decisions"."title" ~ '[^[:space:]]' and char_length("decisions"."title") <= 400),
	CONSTRAINT "decisions_body_bounded" CHECK (char_length("decisions"."body") <= 20000),
	CONSTRAINT "decisions_origin_shape" CHECK ((
        "decisions"."origin_kind" = 'prose' and "decisions"."origin_question_id" is null and "decisions"."origin_answer_revision" is null
      ) or (
        "decisions"."origin_kind" = 'question' and "decisions"."origin_question_id" is not null and "decisions"."origin_answer_revision" is null
      ) or (
        "decisions"."origin_kind" = 'answer' and "decisions"."origin_question_id" is not null
        and "decisions"."origin_answer_revision" is not null and "decisions"."origin_answer_revision" > 0
      ))
);
--> statement-breakpoint
ALTER TABLE "decision_events" ADD CONSTRAINT "decision_events_workspace_project_decision_fk" FOREIGN KEY ("workspace_id","project_id","decision_id") REFERENCES "public"."decisions"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_events" ADD CONSTRAINT "decision_events_workspace_actor_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_revision_links" ADD CONSTRAINT "decision_revision_links_revision_fk" FOREIGN KEY ("workspace_id","project_id","decision_id","revision") REFERENCES "public"."decision_revisions"("workspace_id","project_id","decision_id","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_revision_links" ADD CONSTRAINT "decision_revision_links_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_revisions" ADD CONSTRAINT "decision_revisions_workspace_project_decision_fk" FOREIGN KEY ("workspace_id","project_id","decision_id") REFERENCES "public"."decisions"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_revisions" ADD CONSTRAINT "decision_revisions_workspace_author_fk" FOREIGN KEY ("workspace_id","author_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_revisions" ADD CONSTRAINT "decision_revisions_workspace_project_question_fk" FOREIGN KEY ("workspace_id","project_id","origin_question_id") REFERENCES "public"."questions"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_revisions" ADD CONSTRAINT "decision_revisions_origin_answer_fk" FOREIGN KEY ("origin_question_id","origin_answer_revision") REFERENCES "public"."answer_revisions"("question_id","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_workspace_creator_fk" FOREIGN KEY ("workspace_id","created_by_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_workspace_project_successor_fk" FOREIGN KEY ("workspace_id","project_id","successor_id") REFERENCES "public"."decisions"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_workspace_project_predecessor_fk" FOREIGN KEY ("workspace_id","project_id","predecessor_id") REFERENCES "public"."decisions"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "decision_events_decision_order_idx" ON "decision_events" USING btree ("workspace_id","project_id","decision_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "decision_revisions_decision_order_idx" ON "decision_revisions" USING btree ("workspace_id","project_id","decision_id","revision");--> statement-breakpoint
CREATE INDEX "decisions_project_state_order_idx" ON "decisions" USING btree ("workspace_id","project_id","state","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "decisions_workspace_project_successor_unique" ON "decisions" USING btree ("workspace_id","project_id","successor_id") WHERE "decisions"."successor_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "decisions_workspace_project_predecessor_unique" ON "decisions" USING btree ("workspace_id","project_id","predecessor_id") WHERE "decisions"."predecessor_id" is not null;--> statement-breakpoint
CREATE FUNCTION public.reject_decision_revision_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = 'Decision revisions are append-only.';
END;
$function$;
--> statement-breakpoint
CREATE TRIGGER decision_revisions_reject_update_delete
BEFORE UPDATE OR DELETE ON public.decision_revisions
FOR EACH ROW
EXECUTE FUNCTION public.reject_decision_revision_mutation();
--> statement-breakpoint
CREATE TRIGGER decision_revisions_reject_truncate
BEFORE TRUNCATE ON public.decision_revisions
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_decision_revision_mutation();
--> statement-breakpoint
CREATE FUNCTION public.reject_decision_revision_link_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = 'Decision revision links are append-only.';
END;
$function$;
--> statement-breakpoint
CREATE TRIGGER decision_revision_links_reject_update_delete
BEFORE UPDATE OR DELETE ON public.decision_revision_links
FOR EACH ROW
EXECUTE FUNCTION public.reject_decision_revision_link_mutation();
--> statement-breakpoint
CREATE TRIGGER decision_revision_links_reject_truncate
BEFORE TRUNCATE ON public.decision_revision_links
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_decision_revision_link_mutation();
--> statement-breakpoint
CREATE FUNCTION public.reject_decision_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = 'Decision events are append-only.';
END;
$function$;
--> statement-breakpoint
CREATE TRIGGER decision_events_reject_update_delete
BEFORE UPDATE OR DELETE ON public.decision_events
FOR EACH ROW
EXECUTE FUNCTION public.reject_decision_event_mutation();
--> statement-breakpoint
CREATE TRIGGER decision_events_reject_truncate
BEFORE TRUNCATE ON public.decision_events
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_decision_event_mutation();
