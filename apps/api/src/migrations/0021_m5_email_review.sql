CREATE TABLE "email_review" (
	"email_id" integer PRIMARY KEY NOT NULL,
	"reading_hash" text NOT NULL,
	"correct" jsonb NOT NULL,
	"note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"reviewed_by" integer NOT NULL,
	"reviewed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "email_review_version_check" CHECK ("email_review"."version" >= 1),
	CONSTRAINT "email_review_reading_hash_check" CHECK ("email_review"."reading_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "email_review" ADD CONSTRAINT "email_review_email_id_email_message_id_fk" FOREIGN KEY ("email_id") REFERENCES "public"."email_message"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_review" ADD CONSTRAINT "email_review_reviewed_by_user_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;