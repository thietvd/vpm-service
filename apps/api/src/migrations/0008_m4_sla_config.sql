CREATE TABLE "holiday" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "holiday_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"calendar_id" integer NOT NULL,
	"date" date NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" integer,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" integer,
	CONSTRAINT "holiday_calendar_id_date_unique" UNIQUE("calendar_id","date"),
	CONSTRAINT "holiday_name_non_empty_check" CHECK (char_length(btrim("holiday"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "sla_commitment" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sla_commitment_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"sla_level_id" integer NOT NULL,
	"with_part" boolean NOT NULL,
	"response_hours" numeric(6, 2) NOT NULL,
	"handling_hours" numeric(6, 2) NOT NULL,
	"tat_hours" numeric(6, 2) NOT NULL,
	"early_arrival_warn_minutes" integer,
	"version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" integer,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" integer,
	CONSTRAINT "sla_commitment_level_with_part_version_unique" UNIQUE("sla_level_id","with_part","version"),
	CONSTRAINT "sla_commitment_version_check" CHECK ("sla_commitment"."version" >= 1),
	CONSTRAINT "sla_commitment_response_hours_check" CHECK ("sla_commitment"."response_hours" > 0 AND "sla_commitment"."response_hours" <= 1000),
	CONSTRAINT "sla_commitment_handling_hours_check" CHECK ("sla_commitment"."handling_hours" > 0 AND "sla_commitment"."handling_hours" <= 1000),
	CONSTRAINT "sla_commitment_tat_hours_check" CHECK ("sla_commitment"."tat_hours" > 0 AND "sla_commitment"."tat_hours" <= 1000),
	CONSTRAINT "sla_commitment_early_arrival_warn_check" CHECK ("sla_commitment"."early_arrival_warn_minutes" IS NULL OR "sla_commitment"."early_arrival_warn_minutes" > 0)
);
--> statement-breakpoint
CREATE TABLE "sla_config" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sla_config_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"customer_id" integer NOT NULL,
	"feedback_threshold_minutes" integer DEFAULT 30 NOT NULL,
	"early_arrival_warn_minutes" integer DEFAULT 180 NOT NULL,
	"subtract_pause" boolean DEFAULT false NOT NULL,
	"running_hours_per_day" numeric(4, 2) DEFAULT 13 NOT NULL,
	"rule_version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" integer,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" integer,
	CONSTRAINT "sla_config_customer_id_rule_version_unique" UNIQUE("customer_id","rule_version"),
	CONSTRAINT "sla_config_rule_version_check" CHECK ("sla_config"."rule_version" >= 1),
	CONSTRAINT "sla_config_feedback_threshold_check" CHECK ("sla_config"."feedback_threshold_minutes" > 0),
	CONSTRAINT "sla_config_early_arrival_warn_check" CHECK ("sla_config"."early_arrival_warn_minutes" > 0),
	CONSTRAINT "sla_config_running_hours_check" CHECK ("sla_config"."running_hours_per_day" > 0 AND "sla_config"."running_hours_per_day" <= 24)
);
--> statement-breakpoint
CREATE TABLE "sla_level" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sla_level_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" integer,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" integer,
	CONSTRAINT "sla_level_name_non_empty_check" CHECK (char_length(btrim("sla_level"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "work_calendar" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "work_calendar_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"customer_id" integer,
	"station_id" integer,
	"weekday_start" text NOT NULL,
	"weekday_end" text NOT NULL,
	"saturday_start" text,
	"saturday_end" text,
	"sunday_start" text,
	"sunday_end" text,
	"timezone" text DEFAULT '+07:00' NOT NULL,
	"version" integer NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" integer,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" integer,
	CONSTRAINT "work_calendar_scope_version_unique" UNIQUE NULLS NOT DISTINCT("customer_id","station_id","version"),
	CONSTRAINT "work_calendar_version_check" CHECK ("work_calendar"."version" >= 1),
	CONSTRAINT "work_calendar_timezone_check" CHECK ("work_calendar"."timezone" = '+07:00'),
	CONSTRAINT "work_calendar_weekday_check" CHECK ("work_calendar"."weekday_start" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "work_calendar"."weekday_end" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "work_calendar"."weekday_end" > "work_calendar"."weekday_start"),
	CONSTRAINT "work_calendar_saturday_pair_check" CHECK (("work_calendar"."saturday_start" IS NULL AND "work_calendar"."saturday_end" IS NULL) OR ("work_calendar"."saturday_start" IS NOT NULL AND "work_calendar"."saturday_end" IS NOT NULL AND "work_calendar"."saturday_start" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "work_calendar"."saturday_end" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "work_calendar"."saturday_end" > "work_calendar"."saturday_start")),
	CONSTRAINT "work_calendar_sunday_pair_check" CHECK (("work_calendar"."sunday_start" IS NULL AND "work_calendar"."sunday_end" IS NULL) OR ("work_calendar"."sunday_start" IS NOT NULL AND "work_calendar"."sunday_end" IS NOT NULL AND "work_calendar"."sunday_start" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "work_calendar"."sunday_end" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "work_calendar"."sunday_end" > "work_calendar"."sunday_start"))
);
--> statement-breakpoint
ALTER TABLE "holiday" ADD CONSTRAINT "holiday_calendar_id_work_calendar_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."work_calendar"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_commitment" ADD CONSTRAINT "sla_commitment_sla_level_id_sla_level_id_fk" FOREIGN KEY ("sla_level_id") REFERENCES "public"."sla_level"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_config" ADD CONSTRAINT "sla_config_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_calendar" ADD CONSTRAINT "work_calendar_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_calendar" ADD CONSTRAINT "work_calendar_station_id_station_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."station"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sla_level_name_lower_idx" ON "sla_level" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "work_calendar_lookup_idx" ON "work_calendar" USING btree ("customer_id","station_id","effective_from","version");--> statement-breakpoint
CREATE INDEX "work_calendar_station_id_idx" ON "work_calendar" USING btree ("station_id");