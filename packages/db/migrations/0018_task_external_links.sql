CREATE TABLE "task_external_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"progress_id" uuid,
	"provider" text DEFAULT 'github' NOT NULL,
	"kind" text NOT NULL,
	"repo_owner" text NOT NULL,
	"repo_name" text NOT NULL,
	"external_ref" text NOT NULL,
	"url" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"cached_state" text,
	"cached_synced_at" timestamp with time zone,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_external_links_provider_valid" CHECK ("task_external_links"."provider" = 'github'),
	CONSTRAINT "task_external_links_kind_valid" CHECK ("task_external_links"."kind" in ('pull_request', 'commit')),
	CONSTRAINT "task_external_links_repo_nonblank" CHECK (char_length("task_external_links"."repo_owner") between 1 and 100 and char_length("task_external_links"."repo_name") between 1 and 100),
	CONSTRAINT "task_external_links_ref_nonblank" CHECK (char_length("task_external_links"."external_ref") between 1 and 64),
	CONSTRAINT "task_external_links_url_valid" CHECK (char_length("task_external_links"."url") between 18 and 2048 and "task_external_links"."url" ~ '^https://github\.com/'),
	CONSTRAINT "task_external_links_title_bounded" CHECK (char_length("task_external_links"."title") <= 300),
	CONSTRAINT "task_external_links_cached_state_valid" CHECK ("task_external_links"."cached_state" is null or "task_external_links"."cached_state" in ('open', 'draft', 'merged', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_progress_fk" FOREIGN KEY ("progress_id") REFERENCES "public"."task_progress"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_creator_fk" FOREIGN KEY ("workspace_id","created_by_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "task_external_links_unique_ref" ON "task_external_links" USING btree ("workspace_id","project_id","task_id","provider","kind","repo_owner","repo_name","external_ref");--> statement-breakpoint
CREATE INDEX "task_external_links_task_order_idx" ON "task_external_links" USING btree ("workspace_id","project_id","task_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);