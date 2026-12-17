CREATE TABLE "equipment" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "equipment_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"serial_no" text NOT NULL,
	"terminal_no" text,
	"equipment_type" text NOT NULL,
	"model" text,
	"manufacturer" text,
	"distributor" text,
	"customer_id" integer NOT NULL,
	"branch_id" integer,
	"station_id" integer NOT NULL,
	"equipment_status" text,
	"service_status" text,
	"sla_level_id" integer,
	"contract_no" text,
	"install_date" date,
	"service_date" date,
	"relocation_date" date,
	"manufacture_date" date,
	"ship_date" date,
	"warranty_start" date,
	"warranty_end" date,
	"software_version" text,
	"firmware_version" text,
	"os" text,
	"os_version" text,
	"note" text,
	"bios_password_enc" "bytea",
	"list_price" numeric(14, 2),
	"sales_price" numeric(14, 2),
	"settlement_price" numeric(14, 2),
	"cost_price" numeric(14, 2),
	"created_at" timestamp with time zone NOT NULL,
	"created_by" integer,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" integer,
	CONSTRAINT "equipment_serial_no_unique" UNIQUE("serial_no"),
	CONSTRAINT "equipment_serial_no_non_empty_check" CHECK (char_length(btrim("equipment"."serial_no")) > 0),
	CONSTRAINT "equipment_list_price_check" CHECK ("equipment"."list_price" IS NULL OR "equipment"."list_price" >= 0),
	CONSTRAINT "equipment_sales_price_check" CHECK ("equipment"."sales_price" IS NULL OR "equipment"."sales_price" >= 0),
	CONSTRAINT "equipment_settlement_price_check" CHECK ("equipment"."settlement_price" IS NULL OR "equipment"."settlement_price" >= 0),
	CONSTRAINT "equipment_cost_price_check" CHECK ("equipment"."cost_price" IS NULL OR "equipment"."cost_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "equipment_contact" (
	"equipment_id" integer NOT NULL,
	"contact_id" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" integer,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" integer,
	CONSTRAINT "equipment_contact_equipment_id_contact_id_pk" PRIMARY KEY("equipment_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "equipment_module" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "equipment_module_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"equipment_id" integer NOT NULL,
	"parent_id" integer,
	"sparepart_code" text NOT NULL,
	"description" text,
	"brand" text,
	"model_type" text,
	"serial_no" text,
	"factory_serial_no" text,
	"hardware_version" text,
	"software_version" text,
	"made_date" date,
	"warranty_start" date,
	"warranty_end" date,
	"ticket_id" integer,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" integer,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" integer,
	CONSTRAINT "equipment_module_equipment_id_id_unique" UNIQUE("equipment_id","id"),
	CONSTRAINT "equipment_module_no_self_parent_check" CHECK ("equipment_module"."parent_id" IS NULL OR "equipment_module"."parent_id" <> "equipment_module"."id")
);
--> statement-breakpoint
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_branch_id_branch_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branch"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_station_id_station_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."station"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_sla_level_id_sla_level_id_fk" FOREIGN KEY ("sla_level_id") REFERENCES "public"."sla_level"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment_contact" ADD CONSTRAINT "equipment_contact_equipment_id_equipment_id_fk" FOREIGN KEY ("equipment_id") REFERENCES "public"."equipment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment_contact" ADD CONSTRAINT "equipment_contact_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment_module" ADD CONSTRAINT "equipment_module_equipment_id_equipment_id_fk" FOREIGN KEY ("equipment_id") REFERENCES "public"."equipment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment_module" ADD CONSTRAINT "equipment_module_same_equipment_parent_fk" FOREIGN KEY ("equipment_id","parent_id") REFERENCES "public"."equipment_module"("equipment_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "equipment_terminal_no_idx" ON "equipment" USING btree ("terminal_no");--> statement-breakpoint
CREATE INDEX "equipment_station_id_idx" ON "equipment" USING btree ("station_id");--> statement-breakpoint
CREATE INDEX "equipment_customer_id_idx" ON "equipment" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "equipment_branch_id_idx" ON "equipment" USING btree ("branch_id");--> statement-breakpoint
CREATE INDEX "equipment_sla_level_id_idx" ON "equipment" USING btree ("sla_level_id");--> statement-breakpoint
CREATE INDEX "equipment_type_idx" ON "equipment" USING btree ("equipment_type");--> statement-breakpoint
CREATE INDEX "equipment_contact_contact_id_idx" ON "equipment_contact" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "equipment_module_equipment_id_idx" ON "equipment_module" USING btree ("equipment_id");--> statement-breakpoint
CREATE INDEX "equipment_module_parent_id_idx" ON "equipment_module" USING btree ("parent_id");