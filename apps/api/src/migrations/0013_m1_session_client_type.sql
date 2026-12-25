ALTER TABLE "user_session" ADD COLUMN "client_type" text;
--> statement-breakpoint
UPDATE "user_session"
SET "revoked_at" = COALESCE("revoked_at", CURRENT_TIMESTAMP), "client_type" = 'WEB'
WHERE "client_type" IS NULL;
--> statement-breakpoint
ALTER TABLE "user_session"
  ALTER COLUMN "client_type" SET NOT NULL,
  ADD CONSTRAINT "user_session_client_type_check" CHECK ("client_type" IN ('WEB', 'APP'));
