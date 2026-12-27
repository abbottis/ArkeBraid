CREATE TABLE "project_review_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"revision_version" integer NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"restored" boolean DEFAULT false NOT NULL,
	"source_actor_id" uuid,
	"source_created_at" timestamp with time zone,
	CONSTRAINT "project_review_policies_workspace_project_id_unique" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "project_review_policies_revision_unique" UNIQUE("workspace_id","project_id","revision_version"),
	CONSTRAINT "project_review_policies_mode_valid" CHECK ("project_review_policies"."mode" in ('direct', 'review')),
	CONSTRAINT "project_review_policies_revision_positive" CHECK ("project_review_policies"."revision_version" > 0),
	CONSTRAINT "project_review_policies_restored_shape" CHECK ("project_review_policies"."restored" = false or ("project_review_policies"."source_actor_id" is not null and "project_review_policies"."source_created_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "task_review_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"reviewer_id" uuid NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"restored" boolean DEFAULT false NOT NULL,
	"source_reviewer_id" uuid,
	"source_created_at" timestamp with time zone,
	CONSTRAINT "task_review_decisions_request_unique" UNIQUE("request_id"),
	CONSTRAINT "task_review_decisions_kind_valid" CHECK ("task_review_decisions"."decision" in ('accepted', 'changes_requested')),
	CONSTRAINT "task_review_decisions_reason_bounded" CHECK (char_length("task_review_decisions"."reason") <= 1000),
	CONSTRAINT "task_review_decisions_change_reason_nonblank" CHECK ("task_review_decisions"."decision" <> 'changes_requested' or "task_review_decisions"."reason" ~ '[^[:space:]]'),
	CONSTRAINT "task_review_decisions_restored_shape" CHECK ("task_review_decisions"."restored" = false or ("task_review_decisions"."source_reviewer_id" is not null and "task_review_decisions"."source_created_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "task_review_pending" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"expected_task_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_review_pending_task_pk" PRIMARY KEY("workspace_id","project_id","task_id"),
	CONSTRAINT "task_review_pending_request_unique" UNIQUE("request_id"),
	CONSTRAINT "task_review_pending_expected_task_version_positive" CHECK ("task_review_pending"."expected_task_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "task_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"submission_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"request_version" integer NOT NULL,
	"task_version" integer NOT NULL,
	"expected_task_version" integer NOT NULL,
	"criterion_ref" text NOT NULL,
	"criterion_version" text NOT NULL,
	"criterion_digest" text NOT NULL,
	"criterion_text" text DEFAULT '' NOT NULL,
	"criteria_missing" boolean DEFAULT false NOT NULL,
	"generation" uuid,
	"requested_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"restored" boolean DEFAULT false NOT NULL,
	"source_requested_by_id" uuid,
	"source_created_at" timestamp with time zone,
	CONSTRAINT "task_reviews_workspace_project_task_id_unique" UNIQUE("workspace_id","project_id","task_id","id"),
	CONSTRAINT "task_reviews_submission_unique" UNIQUE("workspace_id","project_id","submission_id"),
	CONSTRAINT "task_reviews_request_version_unique" UNIQUE("workspace_id","project_id","task_id","request_version"),
	CONSTRAINT "task_reviews_task_version_positive" CHECK ("task_reviews"."task_version" > 0),
	CONSTRAINT "task_reviews_expected_task_version_positive" CHECK ("task_reviews"."expected_task_version" > 0),
	CONSTRAINT "task_reviews_request_version_positive" CHECK ("task_reviews"."request_version" > 0),
	CONSTRAINT "task_reviews_mode_valid" CHECK ("task_reviews"."mode" in ('claimed', 'quick', 'grouping')),
	CONSTRAINT "task_reviews_generation_shape" CHECK (("task_reviews"."mode" = 'grouping' and "task_reviews"."generation" is null) or ("task_reviews"."mode" <> 'grouping' and "task_reviews"."generation" is not null)),
	CONSTRAINT "task_reviews_criterion_ref_valid" CHECK ("task_reviews"."criterion_ref" = 'acceptance_criteria'),
	CONSTRAINT "task_reviews_criterion_version_bounded" CHECK (char_length("task_reviews"."criterion_version") between 1 and 64),
	CONSTRAINT "task_reviews_criterion_digest_shape" CHECK ("task_reviews"."criterion_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "task_reviews_criterion_text_bounded" CHECK (char_length("task_reviews"."criterion_text") <= 20000),
	CONSTRAINT "task_reviews_restored_shape" CHECK ("task_reviews"."restored" = false or ("task_reviews"."source_requested_by_id" is not null and "task_reviews"."source_created_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "review_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "review_policy_revision_id" uuid;--> statement-breakpoint
ALTER TABLE "project_review_policies" ADD CONSTRAINT "project_review_policies_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_review_policies" ADD CONSTRAINT "project_review_policies_workspace_actor_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_review_decisions" ADD CONSTRAINT "task_review_decisions_request_fk" FOREIGN KEY ("workspace_id","project_id","task_id","request_id") REFERENCES "public"."task_reviews"("workspace_id","project_id","task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_review_decisions" ADD CONSTRAINT "task_review_decisions_workspace_reviewer_fk" FOREIGN KEY ("workspace_id","reviewer_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_review_pending" ADD CONSTRAINT "task_review_pending_request_fk" FOREIGN KEY ("workspace_id","project_id","task_id","request_id") REFERENCES "public"."task_reviews"("workspace_id","project_id","task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_reviews" ADD CONSTRAINT "task_reviews_workspace_project_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_reviews" ADD CONSTRAINT "task_reviews_submission_fk" FOREIGN KEY ("workspace_id","project_id","task_id","submission_id") REFERENCES "public"."task_submissions"("workspace_id","project_id","task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_reviews" ADD CONSTRAINT "task_reviews_workspace_requester_fk" FOREIGN KEY ("workspace_id","requested_by_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_review_policies_project_order_idx" ON "project_review_policies" USING btree ("workspace_id","project_id","revision_version" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "task_reviews_task_order_idx" ON "task_reviews" USING btree ("workspace_id","project_id","task_id","request_version" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_workspace_project_review_policy_fk" FOREIGN KEY ("workspace_id","project_id","review_policy_revision_id") REFERENCES "public"."project_review_policies"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE FUNCTION public.reject_task_review_history_mutation() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $function$ BEGIN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Task review history is append-only.'; END; $function$;
--> statement-breakpoint
CREATE TRIGGER project_review_policies_reject_update_delete BEFORE UPDATE OR DELETE ON public.project_review_policies FOR EACH ROW EXECUTE FUNCTION public.reject_task_review_history_mutation();
--> statement-breakpoint
CREATE TRIGGER project_review_policies_reject_truncate BEFORE TRUNCATE ON public.project_review_policies FOR EACH STATEMENT EXECUTE FUNCTION public.reject_task_review_history_mutation();
--> statement-breakpoint
CREATE TRIGGER task_reviews_reject_update_delete BEFORE UPDATE OR DELETE ON public.task_reviews FOR EACH ROW EXECUTE FUNCTION public.reject_task_review_history_mutation();
--> statement-breakpoint
CREATE TRIGGER task_reviews_reject_truncate BEFORE TRUNCATE ON public.task_reviews FOR EACH STATEMENT EXECUTE FUNCTION public.reject_task_review_history_mutation();
--> statement-breakpoint
CREATE TRIGGER task_review_decisions_reject_update_delete BEFORE UPDATE OR DELETE ON public.task_review_decisions FOR EACH ROW EXECUTE FUNCTION public.reject_task_review_history_mutation();
--> statement-breakpoint
CREATE TRIGGER task_review_decisions_reject_truncate BEFORE TRUNCATE ON public.task_review_decisions FOR EACH STATEMENT EXECUTE FUNCTION public.reject_task_review_history_mutation();
