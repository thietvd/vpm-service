ALTER TABLE "email_message" ADD COLUMN "first_processed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "manual_equipment_id" integer;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "manual_edit" jsonb;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "manual_edited_by" integer;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "manual_edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "ignored_note" text;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "ignored_by" integer;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "ignored_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_manual_equipment_id_equipment_id_fk" FOREIGN KEY ("manual_equipment_id") REFERENCES "public"."equipment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_manual_edited_by_user_id_fk" FOREIGN KEY ("manual_edited_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_ignored_by_user_id_fk" FOREIGN KEY ("ignored_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_message_received_at_id_idx" ON "email_message" USING btree ("received_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "email_message_manual_equipment_id_idx" ON "email_message" USING btree ("manual_equipment_id");--> statement-breakpoint
CREATE INDEX "email_message_head_email_id_idx" ON "email_message" USING btree ("head_email_id");--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_version_check" CHECK ("email_message"."version" >= 1);--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_manual_edited_at_check" CHECK (("email_message"."manual_edit" IS NULL) = ("email_message"."manual_edited_at" IS NULL));--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_manual_equipment_id_check" CHECK ("email_message"."manual_equipment_id" IS NULL OR "email_message"."manual_edit" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_ignored_note_check" CHECK (("email_message"."ignored_at" IS NULL) = ("email_message"."ignored_note" IS NULL));--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_ignored_reason_check" CHECK (("email_message"."reason" IS NOT DISTINCT FROM 'TU_CHOI_THU_CONG') = ("email_message"."ignored_at" IS NOT NULL));