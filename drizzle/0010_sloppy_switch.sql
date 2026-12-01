ALTER TABLE "call_peer" ADD COLUMN "video" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "discovery" ADD COLUMN "image_url" text;--> statement-breakpoint
ALTER TABLE "discovery" ADD COLUMN "run_id" uuid;