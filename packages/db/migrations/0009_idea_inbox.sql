CREATE TABLE "ideas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_by_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"converted_at" timestamp with time zone,
	"converted_by_id" uuid,
	"trashed_at" timestamp with time zone,
	"trashed_by_id" uuid,
	CONSTRAINT "ideas_workspace_project_id_unique" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "ideas_title_valid" CHECK (char_length("ideas"."title") between 1 and 200 and "ideas"."title" ~ '[^[:space:]]'),
	CONSTRAINT "ideas_description_length" CHECK (char_length("ideas"."description") <= 20000),
	CONSTRAINT "ideas_version_positive" CHECK ("ideas"."version" > 0),
	CONSTRAINT "ideas_conversion_pair" CHECK (("ideas"."converted_at" is null) = ("ideas"."converted_by_id" is null)),
	CONSTRAINT "ideas_trash_pair" CHECK (("ideas"."trashed_at" is null) = ("ideas"."trashed_by_id" is null)),
	CONSTRAINT "ideas_conversion_excludes_trash" CHECK ("ideas"."converted_at" is null or "ideas"."trashed_at" is null)
);
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "origin_idea_id" uuid;--> statement-breakpoint
ALTER TABLE "ideas" ADD CONSTRAINT "ideas_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ideas" ADD CONSTRAINT "ideas_workspace_creator_fk" FOREIGN KEY ("workspace_id","created_by_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ideas" ADD CONSTRAINT "ideas_workspace_converter_fk" FOREIGN KEY ("workspace_id","converted_by_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ideas" ADD CONSTRAINT "ideas_workspace_trash_actor_fk" FOREIGN KEY ("workspace_id","trashed_by_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_workspace_project_origin_fk" FOREIGN KEY ("workspace_id","project_id","origin_idea_id") REFERENCES "public"."ideas"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tasks_origin_idea_unique" ON "tasks" USING btree ("origin_idea_id") WHERE "tasks"."origin_idea_id" is not null;