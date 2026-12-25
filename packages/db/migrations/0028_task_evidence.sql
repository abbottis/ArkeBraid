CREATE TABLE "task_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"provenance" text NOT NULL,
	"artifact_id" uuid,
	"author_id" uuid,
	"subject_id" uuid,
	"evidence_id" uuid,
	"submission_id" uuid,
	"progress_id" uuid,
	"task_version" integer NOT NULL,
	"artifact_provider" text,
	"artifact_kind" text,
	"artifact_repo_owner" text,
	"artifact_repo_name" text,
	"artifact_external_ref" text,
	"artifact_url" text,
	"artifact_revision" text,
	"artifact_commit" text,
	"artifact_observed_commit" text,
	"artifact_observed_state" text,
	"criterion_ref" text,
	"criterion_version" text,
	"criterion_digest" text,
	"criterion_text" text,
	"criteria_missing" boolean,
	"verdict" text NOT NULL,
	"restored" boolean DEFAULT false NOT NULL,
	"source_provenance" text,
	"source_author_id" uuid,
	"source_subject_id" uuid,
	"source_artifact_id" uuid,
	"source_created_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_evidence_workspace_project_task_id_unique" UNIQUE("workspace_id","project_id","task_id","id"),
	CONSTRAINT "task_evidence_provenance_valid" CHECK ("task_evidence"."provenance" in ('self_report', 'external_observation', 'verified', 'restored_verified')),
	CONSTRAINT "task_evidence_source_provenance_valid" CHECK ("task_evidence"."source_provenance" is null or "task_evidence"."source_provenance" in ('self_report', 'external_observation', 'verified')),
	CONSTRAINT "task_evidence_restored_shape" CHECK ("task_evidence"."restored" = false or ("task_evidence"."source_provenance" is not null and "task_evidence"."source_created_at" is not null)),
	CONSTRAINT "task_evidence_restored_verified_shape" CHECK ("task_evidence"."provenance" <> 'restored_verified' or ("task_evidence"."restored" and "task_evidence"."source_provenance" = 'verified' and "task_evidence"."source_subject_id" is not null and "task_evidence"."evidence_id" is not null and "task_evidence"."submission_id" is not null and "task_evidence"."artifact_id" is null and "task_evidence"."source_artifact_id" is null and "task_evidence"."artifact_provider" is null and "task_evidence"."subject_id" is null and "task_evidence"."criterion_ref" is not null and "task_evidence"."criterion_version" is not null and "task_evidence"."criterion_digest" is not null and "task_evidence"."criterion_text" is not null and "task_evidence"."criteria_missing" is not null)),
	CONSTRAINT "task_evidence_local_verified_shape" CHECK ("task_evidence"."provenance" <> 'verified' or "task_evidence"."restored" = false),
	CONSTRAINT "task_evidence_verdict_valid" CHECK ("task_evidence"."verdict" in ('satisfied', 'not_satisfied', 'unknown')),
	CONSTRAINT "task_evidence_task_version_positive" CHECK ("task_evidence"."task_version" > 0),
	CONSTRAINT "task_evidence_author_shape" CHECK ("task_evidence"."provenance" = 'restored_verified' or "task_evidence"."author_id" is not null),
	CONSTRAINT "task_evidence_self_report_shape" CHECK ("task_evidence"."provenance" <> 'self_report' or ("task_evidence"."artifact_id" is not null and "task_evidence"."artifact_provider" is not null and "task_evidence"."criterion_ref" is not null and "task_evidence"."criterion_version" is not null and "task_evidence"."criterion_digest" is not null and "task_evidence"."criterion_text" is not null and "task_evidence"."criteria_missing" is not null and "task_evidence"."evidence_id" is null)),
	CONSTRAINT "task_evidence_observation_shape" CHECK ("task_evidence"."provenance" <> 'external_observation' or ("task_evidence"."artifact_id" is not null and "task_evidence"."artifact_provider" is not null)),
	CONSTRAINT "task_evidence_verified_shape" CHECK ("task_evidence"."provenance" <> 'verified' or ("task_evidence"."artifact_id" is null and "task_evidence"."artifact_provider" is null and "task_evidence"."evidence_id" is not null and "task_evidence"."submission_id" is not null and "task_evidence"."subject_id" is not null and "task_evidence"."author_id" is not null and "task_evidence"."author_id" <> "task_evidence"."subject_id" and "task_evidence"."criterion_ref" is not null and "task_evidence"."criterion_version" is not null and "task_evidence"."criterion_digest" is not null and "task_evidence"."criterion_text" is not null and "task_evidence"."criteria_missing" is not null)),
	CONSTRAINT "task_evidence_criterion_ref_bounded" CHECK ("task_evidence"."criterion_ref" is null or char_length("task_evidence"."criterion_ref") between 1 and 120),
	CONSTRAINT "task_evidence_criterion_version_bounded" CHECK ("task_evidence"."criterion_version" is null or char_length("task_evidence"."criterion_version") between 1 and 64),
	CONSTRAINT "task_evidence_criterion_digest_shape" CHECK ("task_evidence"."criterion_digest" is null or "task_evidence"."criterion_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "task_evidence_criterion_text_bounded" CHECK ("task_evidence"."criterion_text" is null or char_length("task_evidence"."criterion_text") <= 20000),
	CONSTRAINT "task_evidence_artifact_shape" CHECK (("task_evidence"."artifact_provider" is null and "task_evidence"."artifact_kind" is null and "task_evidence"."artifact_url" is null) or ("task_evidence"."artifact_provider" is not null and "task_evidence"."artifact_kind" is not null and "task_evidence"."artifact_url" is not null)),
	CONSTRAINT "task_evidence_artifact_provider_kind_valid" CHECK ("task_evidence"."artifact_provider" is null or ("task_evidence"."artifact_provider" = 'github' and "task_evidence"."artifact_kind" in ('pull_request', 'commit', 'ci_run')) or ("task_evidence"."artifact_provider" = 'https' and "task_evidence"."artifact_kind" in ('document_url', 'report_url', 'generic_reference'))),
	CONSTRAINT "task_evidence_artifact_repo_nonblank" CHECK ("task_evidence"."artifact_provider" <> 'github' or (char_length("task_evidence"."artifact_repo_owner") between 1 and 100 and char_length("task_evidence"."artifact_repo_name") between 1 and 100)),
	CONSTRAINT "task_evidence_artifact_ref_nonblank" CHECK ("task_evidence"."artifact_provider" <> 'github' or char_length("task_evidence"."artifact_external_ref") between 1 and 64),
	CONSTRAINT "task_evidence_artifact_url_valid" CHECK ("task_evidence"."artifact_url" is null or (char_length("task_evidence"."artifact_url") between 18 and 2048 and "task_evidence"."artifact_url" ~ '^https://' and "task_evidence"."artifact_url" !~ '://[^/]*@' and (("task_evidence"."artifact_provider" = 'github' and "task_evidence"."artifact_url" ~ '^https://github\.com/') or ("task_evidence"."artifact_provider" = 'https' and "task_evidence"."artifact_url" !~ '^https://github\.com/' and "task_evidence"."artifact_url" !~ '[?#]')))),
	CONSTRAINT "task_evidence_artifact_https_subtype_plain" CHECK ("task_evidence"."artifact_provider" <> 'https' or ("task_evidence"."artifact_repo_owner" is null and "task_evidence"."artifact_repo_name" is null and "task_evidence"."artifact_external_ref" is null and "task_evidence"."artifact_commit" is null and "task_evidence"."artifact_observed_commit" is null)),
	CONSTRAINT "task_evidence_artifact_revision_bounded" CHECK ("task_evidence"."artifact_revision" is null or char_length("task_evidence"."artifact_revision") between 1 and 64),
	CONSTRAINT "task_evidence_artifact_commit_shape" CHECK ("task_evidence"."artifact_commit" is null or "task_evidence"."artifact_commit" ~ '^[0-9a-f]{7,40}$'),
	CONSTRAINT "task_evidence_artifact_observed_commit_shape" CHECK ("task_evidence"."artifact_observed_commit" is null or ("task_evidence"."artifact_provider" = 'github' and "task_evidence"."artifact_observed_commit" ~ '^[0-9a-f]{40}$')),
	CONSTRAINT "task_evidence_artifact_observed_state_valid" CHECK ("task_evidence"."artifact_observed_state" is null or "task_evidence"."artifact_observed_state" in ('open', 'draft', 'merged', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "task_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"task_version" integer NOT NULL,
	"submitter_id" uuid NOT NULL,
	"criterion_ref" text NOT NULL,
	"criterion_version" text NOT NULL,
	"criterion_digest" text NOT NULL,
	"criterion_text" text DEFAULT '' NOT NULL,
	"criteria_missing" boolean DEFAULT false NOT NULL,
	"result" text DEFAULT '' NOT NULL,
	"restored" boolean DEFAULT false NOT NULL,
	"source_author_id" uuid,
	"source_created_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_submissions_workspace_project_task_id_unique" UNIQUE("workspace_id","project_id","task_id","id"),
	CONSTRAINT "task_submissions_task_version_positive" CHECK ("task_submissions"."task_version" > 0),
	CONSTRAINT "task_submissions_criterion_ref_bounded" CHECK (char_length("task_submissions"."criterion_ref") between 1 and 120),
	CONSTRAINT "task_submissions_criterion_version_bounded" CHECK (char_length("task_submissions"."criterion_version") between 1 and 64),
	CONSTRAINT "task_submissions_criterion_digest_shape" CHECK ("task_submissions"."criterion_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "task_submissions_criterion_text_bounded" CHECK (char_length("task_submissions"."criterion_text") <= 20000),
	CONSTRAINT "task_submissions_result_bounded" CHECK (char_length("task_submissions"."result") <= 20000),
	CONSTRAINT "task_submissions_restored_shape" CHECK ("task_submissions"."restored" = false or ("task_submissions"."source_author_id" is not null and "task_submissions"."source_created_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "task_evidence" ADD CONSTRAINT "task_evidence_workspace_project_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_evidence" ADD CONSTRAINT "task_evidence_workspace_author_fk" FOREIGN KEY ("workspace_id","author_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_evidence" ADD CONSTRAINT "task_evidence_workspace_subject_fk" FOREIGN KEY ("workspace_id","subject_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_evidence" ADD CONSTRAINT "task_evidence_submission_fk" FOREIGN KEY ("workspace_id","project_id","task_id","submission_id") REFERENCES "public"."task_submissions"("workspace_id","project_id","task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_evidence" ADD CONSTRAINT "task_evidence_progress_fk" FOREIGN KEY ("workspace_id","project_id","task_id","progress_id") REFERENCES "public"."task_progress"("workspace_id","project_id","task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_evidence" ADD CONSTRAINT "task_evidence_evidence_fk" FOREIGN KEY ("workspace_id","project_id","task_id","evidence_id") REFERENCES "public"."task_evidence"("workspace_id","project_id","task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_submissions" ADD CONSTRAINT "task_submissions_workspace_project_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_submissions" ADD CONSTRAINT "task_submissions_workspace_submitter_fk" FOREIGN KEY ("workspace_id","submitter_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_evidence_task_order_idx" ON "task_evidence" USING btree ("workspace_id","project_id","task_id","created_at","id");--> statement-breakpoint
CREATE INDEX "task_submissions_task_order_idx" ON "task_submissions" USING btree ("workspace_id","project_id","task_id","created_at","id");--> statement-breakpoint
CREATE FUNCTION public.reject_task_evidence_history_mutation() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $function$ BEGIN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Task evidence history is append-only.'; END; $function$;
--> statement-breakpoint
CREATE TRIGGER task_evidence_reject_update_delete BEFORE UPDATE OR DELETE ON public.task_evidence FOR EACH ROW EXECUTE FUNCTION public.reject_task_evidence_history_mutation();
--> statement-breakpoint
CREATE TRIGGER task_evidence_reject_truncate BEFORE TRUNCATE ON public.task_evidence FOR EACH STATEMENT EXECUTE FUNCTION public.reject_task_evidence_history_mutation();
--> statement-breakpoint
CREATE TRIGGER task_submissions_reject_update_delete BEFORE UPDATE OR DELETE ON public.task_submissions FOR EACH ROW EXECUTE FUNCTION public.reject_task_evidence_history_mutation();
--> statement-breakpoint
CREATE TRIGGER task_submissions_reject_truncate BEFORE TRUNCATE ON public.task_submissions FOR EACH STATEMENT EXECUTE FUNCTION public.reject_task_evidence_history_mutation();
