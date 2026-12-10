CREATE TABLE "idempotency_records" (
	"workspace_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"key_hash" text NOT NULL,
	"request_hash" text NOT NULL,
	"project_id" uuid NOT NULL,
	"resource_id" uuid NOT NULL,
	"response_status" integer NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "idempotency_records_principal_id_operation_key_hash_pk" PRIMARY KEY("principal_id","operation","key_hash"),
	CONSTRAINT "idempotency_records_operation_nonblank" CHECK ("idempotency_records"."operation" ~ '[^[:space:]]'),
	CONSTRAINT "idempotency_records_key_hash_valid" CHECK ("idempotency_records"."key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "idempotency_records_request_hash_valid" CHECK ("idempotency_records"."request_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "idempotency_records_response_status_valid" CHECK ("idempotency_records"."response_status" in (200, 201)),
	CONSTRAINT "idempotency_records_response_object" CHECK (jsonb_typeof("idempotency_records"."response") = 'object')
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"acceptance_criteria" text DEFAULT '' NOT NULL,
	"lifecycle" text DEFAULT 'open' NOT NULL,
	"assignee_id" uuid,
	"pull_enabled" boolean DEFAULT false NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"position" integer NOT NULL,
	"due_date" date,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_id" uuid NOT NULL,
	"trashed_at" timestamp with time zone,
	"trashed_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tasks_project_number_unique" UNIQUE("project_id","number"),
	CONSTRAINT "tasks_workspace_project_id_unique" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "tasks_number_positive" CHECK ("tasks"."number" > 0),
	CONSTRAINT "tasks_title_nonblank" CHECK ("tasks"."title" ~ '[^[:space:]]'),
	CONSTRAINT "tasks_lifecycle_valid" CHECK ("tasks"."lifecycle" in ('open', 'in_progress', 'done', 'cancelled')),
	CONSTRAINT "tasks_priority_valid" CHECK ("tasks"."priority" in ('low', 'normal', 'high', 'urgent')),
	CONSTRAINT "tasks_position_nonnegative" CHECK ("tasks"."position" >= 0),
	CONSTRAINT "tasks_version_positive" CHECK ("tasks"."version" > 0),
	CONSTRAINT "tasks_trash_shape" CHECK (("tasks"."trashed_at" is null and "tasks"."trashed_by_id" is null) or ("tasks"."trashed_at" is not null and "tasks"."trashed_by_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "next_task_number" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_workspace_membership_fk" FOREIGN KEY ("workspace_id","principal_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_workspace_assignee_fk" FOREIGN KEY ("workspace_id","assignee_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_workspace_creator_fk" FOREIGN KEY ("workspace_id","created_by_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_workspace_trash_actor_fk" FOREIGN KEY ("workspace_id","trashed_by_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idempotency_records_expires_at_idx" ON "idempotency_records" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "tasks_project_lifecycle_order_idx" ON "tasks" USING btree ("workspace_id","project_id","lifecycle","position","created_at","id");--> statement-breakpoint
CREATE INDEX "tasks_project_assignee_idx" ON "tasks" USING btree ("workspace_id","project_id","assignee_id");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_next_task_number_positive" CHECK ("projects"."next_task_number" > 0);