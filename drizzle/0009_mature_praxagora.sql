CREATE TABLE "call_peer" (
	"peer_id" text PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "call_signal" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"from_peer" text NOT NULL,
	"to_peer" text NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discovery" (
	"sys_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sys_created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sys_created_by" uuid,
	"sys_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sys_updated_by" uuid,
	"custom" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"host" text,
	"city" text,
	"venue" text,
	"starts_on" text,
	"ends_on" text,
	"kind" text,
	"summary" text,
	"why" text,
	"url" text,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"confidence" text,
	"status" text DEFAULT 'new' NOT NULL,
	"event_id" uuid,
	"seen" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "discovery_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "event_member" (
	"event_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"duty" text,
	"added_by" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_member_event_id_user_id_pk" PRIMARY KEY("event_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "expense" (
	"sys_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sys_created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sys_created_by" uuid,
	"sys_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sys_updated_by" uuid,
	"custom" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"event_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"category" text DEFAULT 'other' NOT NULL,
	"note" text,
	"spent_on" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_item" (
	"sys_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sys_created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sys_created_by" uuid,
	"sys_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sys_updated_by" uuid,
	"custom" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"event_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"title" text NOT NULL,
	"place" text,
	"user_id" uuid
);
--> statement-breakpoint
CREATE TABLE "room_message" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"author_id" uuid,
	"kind" text DEFAULT 'text' NOT NULL,
	"body" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "event" ADD COLUMN "source_url" text;--> statement-breakpoint
ALTER TABLE "event" ADD COLUMN "team_budget" integer;--> statement-breakpoint
ALTER TABLE "event" ADD COLUMN "team_rules" text;--> statement-breakpoint
ALTER TABLE "call_peer" ADD CONSTRAINT "call_peer_event_id_event_sys_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("sys_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_member" ADD CONSTRAINT "event_member_event_id_event_sys_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("sys_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_member" ADD CONSTRAINT "event_member_user_id_sys_user_sys_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_user"("sys_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense" ADD CONSTRAINT "expense_event_id_event_sys_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("sys_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_item" ADD CONSTRAINT "plan_item_event_id_event_sys_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("sys_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message" ADD CONSTRAINT "room_message_event_id_event_sys_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("sys_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "call_peer_event" ON "call_peer" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "call_signal_to" ON "call_signal" USING btree ("to_peer","id");--> statement-breakpoint
CREATE INDEX "discovery_status" ON "discovery" USING btree ("status","starts_on");--> statement-breakpoint
CREATE INDEX "event_member_user" ON "event_member" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "expense_event" ON "expense" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "plan_item_event" ON "plan_item" USING btree ("event_id","starts_at");--> statement-breakpoint
CREATE INDEX "room_message_event" ON "room_message" USING btree ("event_id","id");