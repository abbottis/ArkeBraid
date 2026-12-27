CREATE TABLE "task_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"payload_format" text DEFAULT 'arkebraid.template' NOT NULL,
	"payload_version" integer DEFAULT 1 NOT NULL,
	"payload" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"archived_by_id" uuid,
	CONSTRAINT "task_templates_workspace_project_id_unique" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "task_templates_kind_valid" CHECK ("task_templates"."kind" in ('task', 'project')),
	CONSTRAINT "task_templates_state_valid" CHECK ("task_templates"."state" in ('active', 'archived')),
	CONSTRAINT "task_templates_version_positive" CHECK ("task_templates"."version" > 0),
	CONSTRAINT "task_templates_name_bounded" CHECK (octet_length("task_templates"."name") between 1 and 800),
	CONSTRAINT "task_templates_description_bounded" CHECK (octet_length("task_templates"."description") between 0 and 8000),
	CONSTRAINT "task_templates_payload_format_fixed" CHECK ("task_templates"."payload_format" = 'arkebraid.template'),
	CONSTRAINT "task_templates_payload_version_fixed" CHECK ("task_templates"."payload_version" = 1),
	CONSTRAINT "task_templates_payload_object" CHECK (jsonb_typeof("task_templates"."payload") = 'object'),
	CONSTRAINT "task_templates_payload_format_ties" CHECK ("task_templates"."payload"->'format' is not distinct from to_jsonb("task_templates"."payload_format")),
	CONSTRAINT "task_templates_payload_version_ties" CHECK ("task_templates"."payload"->'schema_version' is not distinct from to_jsonb("task_templates"."payload_version")),
	CONSTRAINT "task_templates_payload_kind_ties" CHECK ("task_templates"."payload"->'kind' is not distinct from to_jsonb("task_templates"."kind")),
	CONSTRAINT "task_templates_archived_shape" CHECK (("task_templates"."state" = 'active' and "task_templates"."archived_at" is null and "task_templates"."archived_by_id" is null)
        or ("task_templates"."state" = 'archived' and "task_templates"."archived_at" is not null and "task_templates"."archived_by_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "task_templates" ADD CONSTRAINT "task_templates_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_templates" ADD CONSTRAINT "task_templates_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_templates" ADD CONSTRAINT "task_templates_creator_membership_fk" FOREIGN KEY ("workspace_id","created_by_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_templates" ADD CONSTRAINT "task_templates_archiver_membership_fk" FOREIGN KEY ("workspace_id","archived_by_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_templates_workspace_project_keyset_idx" ON "task_templates" USING btree ("workspace_id","project_id","state","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);