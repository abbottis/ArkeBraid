CREATE TABLE "idea_labels" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"idea_id" uuid NOT NULL,
	"label_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idea_labels_pk" PRIMARY KEY("workspace_id","project_id","idea_id","label_id")
);
--> statement-breakpoint
CREATE TABLE "project_labels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text DEFAULT 'slate' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_labels_workspace_project_id_unique" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "project_labels_name_valid" CHECK (char_length("project_labels"."name") between 1 and 40 and "project_labels"."name" ~ '[^[:space:]]'),
	CONSTRAINT "project_labels_color_valid" CHECK ("project_labels"."color" in ('slate', 'blue', 'teal', 'green', 'amber', 'orange', 'red', 'purple')),
	CONSTRAINT "project_labels_description_length" CHECK (char_length("project_labels"."description") <= 200),
	CONSTRAINT "project_labels_version_positive" CHECK ("project_labels"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "task_labels" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"label_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_labels_pk" PRIMARY KEY("workspace_id","project_id","task_id","label_id")
);
--> statement-breakpoint
ALTER TABLE "project_saved_views" ADD COLUMN "label_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "project_saved_views" ADD COLUMN "triage_bucket" text;--> statement-breakpoint
ALTER TABLE "idea_labels" ADD CONSTRAINT "idea_labels_idea_fk" FOREIGN KEY ("workspace_id","project_id","idea_id") REFERENCES "public"."ideas"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idea_labels" ADD CONSTRAINT "idea_labels_label_fk" FOREIGN KEY ("workspace_id","project_id","label_id") REFERENCES "public"."project_labels"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_labels" ADD CONSTRAINT "project_labels_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_labels" ADD CONSTRAINT "task_labels_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_labels" ADD CONSTRAINT "task_labels_label_fk" FOREIGN KEY ("workspace_id","project_id","label_id") REFERENCES "public"."project_labels"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idea_labels_label_idx" ON "idea_labels" USING btree ("workspace_id","project_id","label_id","idea_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_labels_project_name_unique" ON "project_labels" USING btree ("workspace_id","project_id",lower("name"));--> statement-breakpoint
CREATE INDEX "project_labels_project_order_idx" ON "project_labels" USING btree ("workspace_id","project_id","name","id");--> statement-breakpoint
CREATE INDEX "task_labels_label_idx" ON "task_labels" USING btree ("workspace_id","project_id","label_id","task_id");--> statement-breakpoint
ALTER TABLE "project_saved_views" ADD CONSTRAINT "project_saved_views_label_ids_valid" CHECK (cardinality("project_saved_views"."label_ids") <= 20 and array_position("project_saved_views"."label_ids", null) is null);--> statement-breakpoint
ALTER TABLE "project_saved_views" ADD CONSTRAINT "project_saved_views_triage_bucket" CHECK ("project_saved_views"."triage_bucket" is null or "project_saved_views"."triage_bucket" in ('ready_for_handoff', 'waiting_clarification', 'blocked'));