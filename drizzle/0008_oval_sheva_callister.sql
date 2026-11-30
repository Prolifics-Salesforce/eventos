ALTER TABLE "event" ADD COLUMN "origin" text DEFAULT 'events' NOT NULL;--> statement-breakpoint
ALTER TABLE "event" ADD COLUMN "hubspot_row_id" text;--> statement-breakpoint
ALTER TABLE "event" ADD COLUMN "hubspot_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "event" ADD COLUMN "unlisted_at" timestamp with time zone;