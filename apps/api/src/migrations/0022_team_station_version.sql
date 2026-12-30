ALTER TABLE "station" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "team" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "station" ADD CONSTRAINT "station_version_check" CHECK ("station"."version" >= 1);--> statement-breakpoint
ALTER TABLE "team" ADD CONSTRAINT "team_version_check" CHECK ("team"."version" >= 1);