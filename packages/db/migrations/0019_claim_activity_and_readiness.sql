ALTER TABLE "claims" ADD COLUMN "last_progress_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "readiness_policy" jsonb DEFAULT '{"mode":"advisory","require_description":true,"require_acceptance_criteria":false}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_readiness_policy_valid" CHECK (jsonb_typeof("projects"."readiness_policy") = 'object' and "projects"."readiness_policy"->>'mode' in ('advisory', 'strict') and jsonb_typeof("projects"."readiness_policy"->'require_description') = 'boolean' and jsonb_typeof("projects"."readiness_policy"->'require_acceptance_criteria') = 'boolean');--> statement-breakpoint
UPDATE "claims" AS c
SET "last_progress_at" = p."latest"
FROM (
  SELECT "generation", MAX("created_at") AS "latest"
  FROM "task_progress"
  GROUP BY "generation"
) AS p
WHERE c."generation" = p."generation";