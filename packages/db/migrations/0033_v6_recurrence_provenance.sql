ALTER TABLE "task_series" ADD COLUMN "restored" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "task_series" ADD COLUMN "source_state" text;--> statement-breakpoint
ALTER TABLE "task_series" ADD COLUMN "source_created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_series_revisions" ADD COLUMN "restored" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "task_series_revisions" ADD COLUMN "source_created_by_id" uuid;--> statement-breakpoint
ALTER TABLE "task_series_revisions" ADD COLUMN "source_created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_series" ADD CONSTRAINT "task_series_restored_shape" CHECK ("task_series"."restored" = false or ("task_series"."source_state" is not null and "task_series"."source_created_at" is not null));--> statement-breakpoint
ALTER TABLE "task_series" ADD CONSTRAINT "task_series_source_state_valid" CHECK ("task_series"."source_state" is null or "task_series"."source_state" in ('active', 'paused', 'ended'));--> statement-breakpoint
ALTER TABLE "task_series_revisions" ADD CONSTRAINT "task_series_revisions_restored_shape" CHECK ("task_series_revisions"."restored" = false or ("task_series_revisions"."source_created_by_id" is not null and "task_series_revisions"."source_created_at" is not null));