CREATE TABLE "email_message" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "email_message_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"gmail_message_id" text NOT NULL,
	"rfc_message_id" text,
	"gmail_thread_id" text,
	"sender" text NOT NULL,
	"recipients" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"subject" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"header_date" timestamp with time zone,
	"auth_result" jsonb,
	"eml_path" text,
	"has_attachment" boolean,
	"state" text DEFAULT 'MOI' NOT NULL,
	"reason" text,
	"customer_id" integer,
	"template_id" integer,
	"template_version" integer,
	"reference_no" text,
	"step" text,
	"lifecycle" text,
	"head_email_id" integer,
	"equipment_id" integer,
	"fault_start_time" timestamp with time zone,
	"parsed" jsonb,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "email_message_gmail_message_id_unique" UNIQUE("gmail_message_id"),
	CONSTRAINT "email_message_state_check" CHECK ("email_message"."state" IN ('MOI', 'BO_QUA', 'DA_PHAN_TICH', 'CHO_XAC_NHAN', 'HANG_DOI_TAY', 'TRUNG', 'DA_CAP_NHAT_TICKET', 'TMS_KHONG_KHOP', 'DA_TAO_TICKET', 'LOI')),
	CONSTRAINT "email_message_reason_check" CHECK (("email_message"."state" = 'BO_QUA' AND "email_message"."reason" IS NOT NULL AND "email_message"."reason" IN ('RE_FW', 'NGUOI_GUI_LA', 'VONG_LAP', 'TU_CHOI_THU_CONG')) OR ("email_message"."state" = 'HANG_DOI_TAY' AND "email_message"."reason" IS NOT NULL AND "email_message"."reason" IN ('KHONG_KHOP_MAU', 'THIEU_TRUONG_BAT_BUOC', 'BUOC_TMS_LA', 'LOAI_LOI_CAN_DUYET', 'KHONG_TIM_THAY_THIET_BI', 'NHIEU_THIET_BI', 'KHAC_KHACH_HANG', 'XAC_THUC_THAT_BAI', 'LOI_HE_THONG')) OR ("email_message"."state" NOT IN ('BO_QUA', 'HANG_DOI_TAY') AND "email_message"."reason" IS NULL)),
	CONSTRAINT "email_message_sender_check" CHECK ("email_message"."sender" = lower("email_message"."sender")),
	CONSTRAINT "email_message_last_error_check" CHECK ("email_message"."last_error" IN ('EML_FETCH_FAILED', 'EML_STORE_FAILED', 'EML_READ_FAILED', 'PARSE_FAILED', 'PROCESS_FAILED'))
);
--> statement-breakpoint
CREATE TABLE "email_template" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "email_template_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"customer_id" integer NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"mode" text DEFAULT 'OFF' NOT NULL,
	"condition" jsonb NOT NULL,
	"fields" jsonb NOT NULL,
	"options" jsonb NOT NULL,
	"defaults" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" integer,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" integer,
	CONSTRAINT "email_template_code_unique" UNIQUE("code"),
	CONSTRAINT "email_template_code_format_check" CHECK ("email_template"."code" ~ '^[a-z0-9][a-z0-9-]{1,48}$'),
	CONSTRAINT "email_template_version_check" CHECK ("email_template"."version" >= 1),
	CONSTRAINT "email_template_mode_check" CHECK ("email_template"."mode" IN ('OFF', 'CHAY_THU', 'HO_TRO', 'TU_DONG'))
);
--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_template_id_email_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."email_template"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_head_email_id_email_message_id_fk" FOREIGN KEY ("head_email_id") REFERENCES "public"."email_message"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_equipment_id_equipment_id_fk" FOREIGN KEY ("equipment_id") REFERENCES "public"."equipment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_template" ADD CONSTRAINT "email_template_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_message_customer_id_reference_no_received_at_idx" ON "email_message" USING btree ("customer_id","reference_no","received_at");--> statement-breakpoint
CREATE INDEX "email_message_customer_id_rfc_message_id_idx" ON "email_message" USING btree ("customer_id","rfc_message_id");--> statement-breakpoint
CREATE INDEX "email_message_equipment_id_fault_start_time_idx" ON "email_message" USING btree ("equipment_id","fault_start_time");--> statement-breakpoint
CREATE INDEX "email_message_state_received_at_idx" ON "email_message" USING btree ("state","received_at");--> statement-breakpoint
CREATE INDEX "email_message_template_id_received_at_idx" ON "email_message" USING btree ("template_id","received_at");