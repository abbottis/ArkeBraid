ALTER TABLE "task_external_links" DROP CONSTRAINT "task_external_links_provider_valid";--> statement-breakpoint
ALTER TABLE "task_external_links" DROP CONSTRAINT "task_external_links_kind_valid";--> statement-breakpoint
ALTER TABLE "task_external_links" DROP CONSTRAINT "task_external_links_repo_nonblank";--> statement-breakpoint
ALTER TABLE "task_external_links" DROP CONSTRAINT "task_external_links_ref_nonblank";--> statement-breakpoint
ALTER TABLE "task_external_links" DROP CONSTRAINT "task_external_links_url_valid";--> statement-breakpoint
ALTER TABLE "task_external_links" ALTER COLUMN "repo_owner" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "task_external_links" ALTER COLUMN "repo_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "task_external_links" ALTER COLUMN "external_ref" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "task_external_links" ADD COLUMN "label" text;--> statement-breakpoint
ALTER TABLE "task_external_links" ADD COLUMN "source" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "task_external_links" ADD COLUMN "revision" text;--> statement-breakpoint
ALTER TABLE "task_external_links" ADD COLUMN "commit" text;--> statement-breakpoint
ALTER TABLE "task_external_links" ADD COLUMN "version" text;--> statement-breakpoint
CREATE UNIQUE INDEX "task_external_links_https_unique_ref" ON "task_external_links" USING btree ("workspace_id","project_id","task_id","kind","url") WHERE "task_external_links"."provider" = 'https';--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_url_https" CHECK ("task_external_links"."provider" = 'github' or "task_external_links"."url" ~ '^https://');--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_url_no_credentials" CHECK ("task_external_links"."provider" = 'github' or "task_external_links"."url" !~ '://[^/]*@');--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_provider_kind_valid" CHECK (("task_external_links"."provider" = 'github' and "task_external_links"."kind" in ('pull_request', 'commit', 'ci_run')) or ("task_external_links"."provider" = 'https' and "task_external_links"."kind" in ('document_url', 'report_url', 'generic_reference')));--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_https_subtype_plain" CHECK ("task_external_links"."provider" <> 'https' or ("task_external_links"."repo_owner" is null and "task_external_links"."repo_name" is null and "task_external_links"."external_ref" is null));--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_ci_run_ref_digits" CHECK ("task_external_links"."provider" <> 'github' or "task_external_links"."kind" <> 'ci_run' or ("task_external_links"."external_ref" ~ '^[1-9][0-9]{0,63}$'));--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_url_generic_plain" CHECK ("task_external_links"."provider" = 'github' or "task_external_links"."url" !~ '[?#]');--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_label_bounded" CHECK ("task_external_links"."label" is null or char_length("task_external_links"."label") between 1 and 120);--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_source_bounded" CHECK (char_length("task_external_links"."source") between 1 and 64);--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_revision_bounded" CHECK ("task_external_links"."revision" is null or char_length("task_external_links"."revision") between 1 and 64);--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_commit_shape" CHECK ("task_external_links"."commit" is null or "task_external_links"."commit" ~ '^[0-9a-f]{7,40}$');--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_version_bounded" CHECK ("task_external_links"."version" is null or char_length("task_external_links"."version") between 1 and 64);--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_provider_valid" CHECK ("task_external_links"."provider" in ('github', 'https'));--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_kind_valid" CHECK ("task_external_links"."kind" in ('pull_request', 'commit', 'ci_run', 'document_url', 'report_url', 'generic_reference'));--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_repo_nonblank" CHECK (("task_external_links"."provider" <> 'github') or (char_length("task_external_links"."repo_owner") between 1 and 100 and char_length("task_external_links"."repo_name") between 1 and 100));--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_ref_nonblank" CHECK (("task_external_links"."provider" <> 'github') or char_length("task_external_links"."external_ref") between 1 and 64);--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_url_valid" CHECK (char_length("task_external_links"."url") between 18 and 2048 and (("task_external_links"."provider" <> 'github') or "task_external_links"."url" ~ '^https://github\.com/'));