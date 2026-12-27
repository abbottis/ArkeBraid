CREATE TABLE "context_snapshot_texts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"state" text NOT NULL,
	"working_rules" text,
	"acceptance_criteria" text,
	"working_rules_bytes" integer,
	"acceptance_criteria_bytes" integer,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "context_snapshot_texts_state_valid" CHECK ("context_snapshot_texts"."state" in ('captured', 'capacity')),
	CONSTRAINT "context_snapshot_texts_captured_shape" CHECK (("context_snapshot_texts"."state" = 'captured' and "context_snapshot_texts"."working_rules" is not null and "context_snapshot_texts"."acceptance_criteria" is not null and "context_snapshot_texts"."working_rules_bytes" is not null and "context_snapshot_texts"."acceptance_criteria_bytes" is not null) or ("context_snapshot_texts"."state" = 'capacity' and "context_snapshot_texts"."working_rules" is null and "context_snapshot_texts"."acceptance_criteria" is null and "context_snapshot_texts"."working_rules_bytes" is null and "context_snapshot_texts"."acceptance_criteria_bytes" is null)),
	CONSTRAINT "context_snapshot_texts_byte_guard" CHECK (("context_snapshot_texts"."working_rules" is null or ("context_snapshot_texts"."working_rules_bytes" = octet_length("context_snapshot_texts"."working_rules") and "context_snapshot_texts"."working_rules_bytes" >= 0 and "context_snapshot_texts"."working_rules_bytes" <= 160000)) and ("context_snapshot_texts"."acceptance_criteria" is null or ("context_snapshot_texts"."acceptance_criteria_bytes" = octet_length("context_snapshot_texts"."acceptance_criteria") and "context_snapshot_texts"."acceptance_criteria_bytes" >= 0 and "context_snapshot_texts"."acceptance_criteria_bytes" <= 160000))),
	CONSTRAINT "context_snapshot_texts_pair_bounded" CHECK (coalesce("context_snapshot_texts"."working_rules_bytes", 0) + coalesce("context_snapshot_texts"."acceptance_criteria_bytes", 0) <= 160000)
);
--> statement-breakpoint
CREATE TABLE "project_context_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"revision_version" integer NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_context_policies_workspace_project_id_unique" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "project_context_policies_revision_unique" UNIQUE("workspace_id","project_id","revision_version"),
	CONSTRAINT "project_context_policies_mode_valid" CHECK ("project_context_policies"."mode" in ('disabled', 'enabled')),
	CONSTRAINT "project_context_policies_revision_positive" CHECK ("project_context_policies"."revision_version" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "context_snapshots_scope_generation_unique" ON "context_snapshots" USING btree ("workspace_id","project_id","task_id","generation");--> statement-breakpoint
ALTER TABLE "context_snapshot_texts" ADD CONSTRAINT "context_snapshot_texts_snapshot_fk" FOREIGN KEY ("workspace_id","project_id","task_id","generation") REFERENCES "public"."context_snapshots"("workspace_id","project_id","task_id","generation") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_context_policies" ADD CONSTRAINT "project_context_policies_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_context_policies" ADD CONSTRAINT "project_context_policies_workspace_actor_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "context_snapshot_texts_generation_unique" ON "context_snapshot_texts" USING btree ("generation");--> statement-breakpoint
CREATE INDEX "context_snapshot_texts_project_order_idx" ON "context_snapshot_texts" USING btree ("workspace_id","project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "context_snapshot_texts_project_captured_idx" ON "context_snapshot_texts" USING btree ("workspace_id","project_id") WHERE "context_snapshot_texts"."state" = 'captured';--> statement-breakpoint
CREATE INDEX "project_context_policies_project_order_idx" ON "project_context_policies" USING btree ("workspace_id","project_id","revision_version" DESC NULLS LAST);--> statement-breakpoint
CREATE FUNCTION public.reject_context_snapshot_text_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = 'Context snapshot texts are append-only.';
END;
$function$;
--> statement-breakpoint
CREATE TRIGGER context_snapshot_texts_reject_update_delete
BEFORE UPDATE OR DELETE ON public.context_snapshot_texts
FOR EACH ROW
EXECUTE FUNCTION public.reject_context_snapshot_text_mutation();
--> statement-breakpoint
CREATE TRIGGER context_snapshot_texts_reject_truncate
BEFORE TRUNCATE ON public.context_snapshot_texts
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_context_snapshot_text_mutation();
--> statement-breakpoint
CREATE FUNCTION public.reject_context_policy_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = 'Context policies are append-only.';
END;
$function$;
--> statement-breakpoint
CREATE TRIGGER project_context_policies_reject_update_delete
BEFORE UPDATE OR DELETE ON public.project_context_policies
FOR EACH ROW
EXECUTE FUNCTION public.reject_context_policy_mutation();
--> statement-breakpoint
CREATE TRIGGER project_context_policies_reject_truncate
BEFORE TRUNCATE ON public.project_context_policies
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_context_policy_mutation();
