ALTER TABLE "notification_deliveries" DROP CONSTRAINT "notification_deliveries_state_valid";--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "lease_token" uuid;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "lease_owner" varchar(64);--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "last_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "last_error_code" varchar(64);--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "notification_deliveries_claim_idx" ON "notification_deliveries" USING btree ("state","next_attempt_at","created_at","id");--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_attempts_bounded" CHECK ("notification_deliveries"."attempts" between 0 and 255);--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_lease_shape" CHECK ((
        "notification_deliveries"."state" = 'processing'
        and "notification_deliveries"."lease_token" is not null
        and "notification_deliveries"."lease_owner" is not null
        and "notification_deliveries"."lease_until" is not null
      ) or (
        "notification_deliveries"."state" <> 'processing'
        and "notification_deliveries"."lease_token" is null
        and "notification_deliveries"."lease_owner" is null
        and "notification_deliveries"."lease_until" is null
      ));--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_sent_shape" CHECK ((
        "notification_deliveries"."state" = 'sent' and "notification_deliveries"."sent_at" is not null
      ) or (
        "notification_deliveries"."state" <> 'sent' and "notification_deliveries"."sent_at" is null
      ));--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_state_valid" CHECK ("notification_deliveries"."state" in ('pending', 'processing', 'sent', 'failed', 'dead_letter'));