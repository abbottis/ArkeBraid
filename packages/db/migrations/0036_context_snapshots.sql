CREATE TABLE "context_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"author_id" uuid NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"project_version" integer NOT NULL,
	"task_version" integer NOT NULL,
	"metadata" jsonb NOT NULL,
	CONSTRAINT "context_snapshots_schema_version_positive" CHECK ("context_snapshots"."schema_version" > 0),
	CONSTRAINT "context_snapshots_project_version_positive" CHECK ("context_snapshots"."project_version" > 0),
	CONSTRAINT "context_snapshots_task_version_positive" CHECK ("context_snapshots"."task_version" > 0),
	CONSTRAINT "context_snapshots_metadata_object" CHECK (jsonb_typeof("context_snapshots"."metadata") = 'object'),
	CONSTRAINT "context_snapshots_metadata_bounded" CHECK (octet_length("context_snapshots"."metadata"::text) <= 16384)
);
--> statement-breakpoint
ALTER TABLE "context_snapshots" ADD CONSTRAINT "context_snapshots_workspace_project_task_generation_fk" FOREIGN KEY ("workspace_id","project_id","task_id","generation") REFERENCES "public"."claims"("workspace_id","project_id","task_id","generation") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_snapshots" ADD CONSTRAINT "context_snapshots_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_snapshots" ADD CONSTRAINT "context_snapshots_workspace_project_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_snapshots" ADD CONSTRAINT "context_snapshots_workspace_author_fk" FOREIGN KEY ("workspace_id","author_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "context_snapshots_generation_unique" ON "context_snapshots" USING btree ("generation");--> statement-breakpoint
CREATE INDEX "context_snapshots_project_order_idx" ON "context_snapshots" USING btree ("workspace_id","project_id","captured_at","id");--> statement-breakpoint
CREATE FUNCTION public.reject_context_snapshot_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = 'Context snapshots are append-only.';
END;
$function$;
--> statement-breakpoint
CREATE TRIGGER context_snapshots_reject_update_delete
BEFORE UPDATE OR DELETE ON public.context_snapshots
FOR EACH ROW
EXECUTE FUNCTION public.reject_context_snapshot_mutation();
--> statement-breakpoint
CREATE TRIGGER context_snapshots_reject_truncate
BEFORE TRUNCATE ON public.context_snapshots
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_context_snapshot_mutation();
