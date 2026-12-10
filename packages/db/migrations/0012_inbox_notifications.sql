CREATE TABLE "notification_channels" (
	"workspace_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"destination" text,
	"binding_id" uuid,
	"verified_at" timestamp with time zone,
	CONSTRAINT "notification_channels_workspace_id_principal_id_channel_pk" PRIMARY KEY("workspace_id","principal_id","channel"),
	CONSTRAINT "notification_channels_channel_valid" CHECK ("notification_channels"."channel" in ('email', 'telegram')),
	CONSTRAINT "notification_channels_version_positive" CHECK ("notification_channels"."version" > 0),
	CONSTRAINT "notification_channels_binding_shape" CHECK ((
        ("notification_channels"."destination" is null and "notification_channels"."binding_id" is null and "notification_channels"."verified_at" is null)
        or
        (
          "notification_channels"."destination" is not null and "notification_channels"."binding_id" is not null and "notification_channels"."verified_at" is not null
          and octet_length("notification_channels"."destination") between 1 and 254
          and "notification_channels"."destination" !~ '[[:space:][:cntrl:]]'
          and (
            ("notification_channels"."channel" = 'email' and "notification_channels"."destination" ~ '^[^@]+@[^@]+$')
            or
            ("notification_channels"."channel" = 'telegram' and "notification_channels"."destination" ~ '^[1-9][0-9]{0,15}$')
          )
        )
      ))
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_event_valid";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_question_version_positive";--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "question_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "question_version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "binding_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "task_version" integer;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_workspace_member_fk" FOREIGN KEY ("workspace_id","principal_id") REFERENCES "public"."memberships"("workspace_id","principal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspace_project_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_task_source_recipient_unique" UNIQUE("task_id","task_version","event","recipient_id");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_event_source_shape" CHECK ((
        (
          "notifications"."event" in ('question_created', 'question_reopened', 'question_reassigned', 'question_answered')
          and "notifications"."question_id" is not null and "notifications"."question_version" is not null and "notifications"."question_version" > 0
          and "notifications"."task_version" is null
        )
        or
        (
          "notifications"."event" = 'task_assigned'
          and "notifications"."task_id" is not null and "notifications"."task_version" is not null and "notifications"."task_version" > 0
          and "notifications"."question_id" is null and "notifications"."question_version" is null
        )
      ));