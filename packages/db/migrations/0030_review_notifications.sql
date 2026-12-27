ALTER TABLE "notifications" DROP CONSTRAINT "notifications_event_source_shape";--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_event_source_shape" CHECK ((
        (
          "notifications"."event" in ('question_created', 'question_reopened', 'question_reassigned', 'question_answered')
          and "notifications"."question_id" is not null and "notifications"."question_version" is not null and "notifications"."question_version" > 0
          and "notifications"."task_version" is null
        )
        or
        (
          "notifications"."event" in ('task_assigned', 'task_review_requested', 'task_review_decided')
          and "notifications"."task_id" is not null and "notifications"."task_version" is not null and "notifications"."task_version" > 0
          and "notifications"."question_id" is null and "notifications"."question_version" is null
        )
      ));