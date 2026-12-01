CREATE TABLE "expense_receipt" (
	"expense_id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"mime" text NOT NULL,
	"data" text NOT NULL,
	"sys_created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "expense" ADD COLUMN "status" text DEFAULT 'claimed' NOT NULL;--> statement-breakpoint
ALTER TABLE "expense" ADD COLUMN "decided_by" uuid;--> statement-breakpoint
ALTER TABLE "expense" ADD COLUMN "decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "expense" ADD COLUMN "decision_note" text;--> statement-breakpoint
ALTER TABLE "expense_receipt" ADD CONSTRAINT "expense_receipt_expense_id_expense_sys_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expense"("sys_id") ON DELETE cascade ON UPDATE no action;