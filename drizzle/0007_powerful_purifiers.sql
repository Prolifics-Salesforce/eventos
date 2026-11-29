CREATE TABLE "event_banner" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"mime" text NOT NULL,
	"data" text NOT NULL,
	"sys_updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "event_banner" ADD CONSTRAINT "event_banner_event_id_event_sys_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("sys_id") ON DELETE cascade ON UPDATE no action;