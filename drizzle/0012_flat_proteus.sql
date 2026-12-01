ALTER TABLE "lead" ADD COLUMN "stage" text DEFAULT 'new' NOT NULL;--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "stage_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "next_step" text;--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "next_step_at" timestamp with time zone;--> statement-breakpoint
UPDATE "lead" SET "owner_id" = "captured_by", "stage_at" = "sys_created_at" WHERE "owner_id" IS NULL;
