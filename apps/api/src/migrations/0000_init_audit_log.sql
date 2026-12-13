CREATE TABLE "audit_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"entity" text NOT NULL,
	"entity_id" text NOT NULL,
	"field" text,
	"old_value" text,
	"new_value" text,
	"user_id" integer,
	"at" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "audit_log_source_check" CHECK ("audit_log"."source" IN ('WEB', 'APP', 'SYSTEM', 'EMAIL'))
);
--> statement-breakpoint
CREATE INDEX "audit_log_entity_entity_id_at_idx" ON "audit_log" USING btree ("entity","entity_id","at");