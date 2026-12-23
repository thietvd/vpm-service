ALTER TABLE "role" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "branch" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_config" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "customer" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "role" ADD CONSTRAINT "role_version_check" CHECK ("role"."version" >= 1);--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_version_check" CHECK ("user"."version" >= 1);--> statement-breakpoint
ALTER TABLE "branch" ADD CONSTRAINT "branch_version_check" CHECK ("branch"."version" >= 1);--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_version_check" CHECK ("contact"."version" >= 1);--> statement-breakpoint
ALTER TABLE "customer_config" ADD CONSTRAINT "customer_config_version_check" CHECK ("customer_config"."version" >= 1);--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_version_check" CHECK ("customer"."version" >= 1);