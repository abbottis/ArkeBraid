CREATE TABLE "claims" (
	"generation" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"acquired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by_id" uuid,
	"recovery_reason" text,
	"recovered_by_id" uuid,
	CONSTRAINT "claims_workspace_project_task_generation_unique" UNIQUE("workspace_id","project_id","task_id","generation"),
	CONSTRAINT "claims_state_valid" CHECK ("claims"."state" in ('active', 'released', 'completed', 'invalidated')),
	CONSTRAINT "claims_closure_shape" CHECK ((
        "claims"."state" = 'active'
        and "claims"."closed_at" is null
        and "claims"."closed_by_id" is null
      ) or (
        "claims"."state" <> 'active'
        and "claims"."closed_at" is not null
        and "claims"."closed_by_id" is not null
      )),
	CONSTRAINT "claims_recovery_shape" CHECK ((
        "claims"."recovery_reason" is null
        and "claims"."recovered_by_id" is null
      ) or (
        "claims"."recovery_reason" is not null
        and "claims"."recovered_by_id" is not null
      )),
	CONSTRAINT "claims_recovery_reason_valid" CHECK ("claims"."recovery_reason" is null or (
        "claims"."recovery_reason" ~ '[^[:space:]]'
        and char_length("claims"."recovery_reason") <= 1000
      )),
	CONSTRAINT "claims_invalidation_attributed" CHECK ("claims"."state" <> 'invalidated' or (
        "claims"."recovery_reason" is not null
        and "claims"."recovered_by_id" is not null
      ))
);
--> statement-breakpoint
CREATE TABLE "task_completions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"result" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_completions_generation_unique" UNIQUE("generation"),
	CONSTRAINT "task_completions_result_bounded" CHECK (char_length("task_completions"."result") <= 20000)
);
--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_workspace_project_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_workspace_principal_fk" FOREIGN KEY ("workspace_id","principal_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_workspace_closing_principal_fk" FOREIGN KEY ("workspace_id","closed_by_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_workspace_recovering_principal_fk" FOREIGN KEY ("workspace_id","recovered_by_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_completions" ADD CONSTRAINT "task_completions_workspace_project_task_generation_fk" FOREIGN KEY ("workspace_id","project_id","task_id","generation") REFERENCES "public"."claims"("workspace_id","project_id","task_id","generation") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_completions" ADD CONSTRAINT "task_completions_workspace_author_fk" FOREIGN KEY ("workspace_id","author_id") REFERENCES "public"."principals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "claims_one_active_per_task" ON "claims" USING btree ("task_id") WHERE "claims"."state" = 'active';--> statement-breakpoint
CREATE INDEX "task_completions_task_latest_idx" ON "task_completions" USING btree ("workspace_id","project_id","task_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);