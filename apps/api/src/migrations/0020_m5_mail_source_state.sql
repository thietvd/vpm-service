CREATE TABLE "mail_source_state" (
	"source" text PRIMARY KEY NOT NULL,
	"first_started_at" timestamp with time zone NOT NULL,
	"last_started_at" timestamp with time zone NOT NULL,
	"last_success_at" timestamp with time zone,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"failure_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "mail_source_state_source_check" CHECK ("mail_source_state"."source" ~ '^[a-z0-9][a-z0-9-]{0,30}$'),
	CONSTRAINT "mail_source_state_last_error_check" CHECK ("mail_source_state"."last_error" IN ('MAILBOX_AUTH_FAILED', 'MAILBOX_UNREACHABLE', 'MAILBOX_LIST_FAILED', 'MAILBOX_SETTLE_FAILED', 'MAIL_INGEST_FAILED')),
	CONSTRAINT "mail_source_state_last_error_at_check" CHECK (("mail_source_state"."last_error" IS NULL) = ("mail_source_state"."last_error_at" IS NULL)),
	CONSTRAINT "mail_source_state_failure_count_check" CHECK ("mail_source_state"."failure_count" >= 0)
);
