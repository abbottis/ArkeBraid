CREATE TABLE "recurrence_occurrences" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"series_id" uuid NOT NULL,
	"local_date" date NOT NULL,
	"series_revision" integer NOT NULL,
	"task_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurrence_occurrences_identity_pk" PRIMARY KEY("workspace_id","series_id","local_date"),
	CONSTRAINT "recurrence_occurrences_task_unique" UNIQUE("workspace_id","project_id","task_id"),
	CONSTRAINT "recurrence_occurrences_revision_positive" CHECK ("recurrence_occurrences"."series_revision" > 0),
	CONSTRAINT "recurrence_occurrences_date_in_supported_range" CHECK ("recurrence_occurrences"."local_date" between '0001-01-01' and '9999-12-31')
);
--> statement-breakpoint
CREATE TABLE "task_series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"current_revision" integer,
	"next_local_date" date,
	"skipped_through_local_date" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_series_workspace_project_id_unique" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "task_series_state_valid" CHECK ("task_series"."state" in ('active', 'paused', 'ended')),
	CONSTRAINT "task_series_version_positive" CHECK ("task_series"."version" > 0),
	CONSTRAINT "task_series_current_revision_positive" CHECK ("task_series"."current_revision" is null or "task_series"."current_revision" > 0),
	CONSTRAINT "task_series_dates_in_supported_range" CHECK ((
        ("task_series"."next_local_date" is null or "task_series"."next_local_date" between '0001-01-01' and '9999-12-31')
        and ("task_series"."skipped_through_local_date" is null or "task_series"."skipped_through_local_date" between '0001-01-01' and '9999-12-31')
      )),
	CONSTRAINT "task_series_skipped_through_before_next" CHECK ("task_series"."skipped_through_local_date" is null or "task_series"."next_local_date" is null or "task_series"."skipped_through_local_date" < "task_series"."next_local_date")
);
--> statement-breakpoint
CREATE TABLE "task_series_revisions" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"series_id" uuid NOT NULL,
	"template_revision" integer NOT NULL,
	"cadence" text NOT NULL,
	"interval" integer NOT NULL,
	"weekday" integer,
	"month_day" integer,
	"start_local_date" date NOT NULL,
	"end_local_date" date,
	"timezone" text NOT NULL,
	"due_date_offset_days" integer NOT NULL,
	"planned" jsonb NOT NULL,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_series_revisions_identity_pk" PRIMARY KEY("workspace_id","project_id","series_id","template_revision"),
	CONSTRAINT "task_series_revisions_cadence_valid" CHECK ("task_series_revisions"."cadence" in ('daily', 'weekly', 'monthly')),
	CONSTRAINT "task_series_revisions_interval_bounded" CHECK ("task_series_revisions"."interval" between 1 and 365),
	CONSTRAINT "task_series_revisions_revision_positive" CHECK ("task_series_revisions"."template_revision" > 0),
	CONSTRAINT "task_series_revisions_due_offset_bounded" CHECK ("task_series_revisions"."due_date_offset_days" between 0 and 3650),
	CONSTRAINT "task_series_revisions_weekday_range" CHECK ("task_series_revisions"."weekday" is null or ("task_series_revisions"."weekday" >= 1 and "task_series_revisions"."weekday" <= 7)),
	CONSTRAINT "task_series_revisions_month_day_range" CHECK ("task_series_revisions"."month_day" is null or ("task_series_revisions"."month_day" >= 1 and "task_series_revisions"."month_day" <= 31)),
	CONSTRAINT "task_series_revisions_end_not_before_start" CHECK ("task_series_revisions"."end_local_date" is null or "task_series_revisions"."end_local_date" >= "task_series_revisions"."start_local_date"),
	CONSTRAINT "task_series_revisions_cadence_shape" CHECK ((
        ("task_series_revisions"."cadence" = 'daily' and "task_series_revisions"."weekday" is null and "task_series_revisions"."month_day" is null)
        or
        ("task_series_revisions"."cadence" = 'weekly' and "task_series_revisions"."weekday" is not null and "task_series_revisions"."month_day" is null)
        or
        ("task_series_revisions"."cadence" = 'monthly' and "task_series_revisions"."month_day" is not null and "task_series_revisions"."weekday" is null)
      )),
	CONSTRAINT "task_series_revisions_dates_in_supported_range" CHECK ((
        "task_series_revisions"."start_local_date" between '0001-01-01' and '9999-12-31'
        and ("task_series_revisions"."end_local_date" is null or "task_series_revisions"."end_local_date" between '0001-01-01' and '9999-12-31')
      ))
);
--> statement-breakpoint
ALTER TABLE "recurrence_occurrences" ADD CONSTRAINT "recurrence_occurrences_revision_fk" FOREIGN KEY ("workspace_id","project_id","series_id","series_revision") REFERENCES "public"."task_series_revisions"("workspace_id","project_id","series_id","template_revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurrence_occurrences" ADD CONSTRAINT "recurrence_occurrences_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_series" ADD CONSTRAINT "task_series_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_series" ADD CONSTRAINT "task_series_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_series" ADD CONSTRAINT "task_series_current_revision_fk" FOREIGN KEY ("workspace_id","project_id","id","current_revision") REFERENCES "public"."task_series_revisions"("workspace_id","project_id","series_id","template_revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_series_revisions" ADD CONSTRAINT "task_series_revisions_series_fk" FOREIGN KEY ("workspace_id","project_id","series_id") REFERENCES "public"."task_series"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_series_revisions" ADD CONSTRAINT "task_series_revisions_authorizer_fk" FOREIGN KEY ("workspace_id","created_by_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_series_workspace_project_state_idx" ON "task_series" USING btree ("workspace_id","project_id","state","next_local_date");