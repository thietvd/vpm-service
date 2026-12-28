import type { AuthResult } from '@vpm/email-parser';
import type {
  EmailMode,
  EmailLastError,
  EmailState,
  EmailTemplateCondition,
  EmailTemplateDefaults,
  EmailTemplateFields,
  EmailTemplateOptions,
  ManualQueueReason,
  ParsedEmailV1,
  ReviewField,
  SkipReason,
} from '@vpm/shared';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { users } from '../../m1-platform/schema.js';
import { customers } from '../../m2-customers/schema.js';
import { equipment } from '../../m3-equipment/schema.js';
import type { MailSourceErrorCode } from './mail-source.js';

/** `email_message.manual_edit`. Null in a field means "use what the machine read". */
export interface EmailManualEditV1 {
  v: 1;
  reference_no: string | null;
  fault_start_time: string | null;
  fault_description: string | null;
  tower: 'LEFT' | 'RIGHT' | null;
  contact_name: string | null;
  contact_phone: string | null;
}

export const emailTemplates = pgTable(
  'email_template',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    customer_id: integer('customer_id')
      .notNull()
      .references(() => customers.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    version: integer('version').notNull().default(1),
    mode: text('mode').$type<EmailMode>().notNull().default('OFF'),
    condition: jsonb('condition').$type<EmailTemplateCondition>().notNull(),
    fields: jsonb('fields').$type<EmailTemplateFields>().notNull(),
    options: jsonb('options').$type<EmailTemplateOptions>().notNull(),
    defaults: jsonb('defaults').$type<EmailTemplateDefaults>().notNull(),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .$defaultFn(() => new Date()),
    created_by: integer('created_by'),
    updated_at: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .$defaultFn(() => new Date()),
    updated_by: integer('updated_by'),
  },
  (table) => [
    unique('email_template_code_unique').on(table.code),
    check('email_template_code_format_check', sql`${table.code} ~ '^[a-z0-9][a-z0-9-]{1,48}$'`),
    check('email_template_version_check', sql`${table.version} >= 1`),
    check(
      'email_template_mode_check',
      sql`${table.mode} IN ('OFF', 'CHAY_THU', 'HO_TRO', 'TU_DONG')`,
    ),
  ],
);

export const emailMessages = pgTable(
  'email_message',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    gmail_message_id: text('gmail_message_id').notNull(),
    rfc_message_id: text('rfc_message_id'),
    gmail_thread_id: text('gmail_thread_id'),
    // Lowercase; empty when `From` does not hold exactly one address.
    sender: text('sender').notNull(),
    recipients: jsonb('recipients').$type<string[]>().notNull().default([]),
    subject: text('subject').notNull(),
    received_at: timestamp('received_at', { withTimezone: true }).notNull(),
    header_date: timestamp('header_date', { withTimezone: true }),
    auth_result: jsonb('auth_result').$type<AuthResult>(),
    eml_path: text('eml_path'),
    // When the file was deleted at the end of its retention time. It tells such a mail from one
    // that never had a file.
    eml_deleted_at: timestamp('eml_deleted_at', { withTimezone: true }),
    // Null while the mail has not been downloaded, or could not be read yet.
    has_attachment: boolean('has_attachment'),
    state: text('state').$type<EmailState>().notNull().default('MOI'),
    reason: text('reason').$type<SkipReason | ManualQueueReason>(),
    customer_id: integer('customer_id').references(() => customers.id),
    template_id: integer('template_id').references(() => emailTemplates.id),
    template_version: integer('template_version'),
    reference_no: text('reference_no'),
    step: text('step'),
    lifecycle: text('lifecycle'),
    head_email_id: integer('head_email_id').references((): AnyPgColumn => emailMessages.id),
    equipment_id: integer('equipment_id').references(() => equipment.id),
    fault_start_time: timestamp('fault_start_time', { withTimezone: true }),
    parsed: jsonb('parsed').$type<ParsedEmailV1>(),
    retry_count: integer('retry_count').notNull().default(0),
    last_error: text('last_error').$type<EmailLastError>(),
    processed_at: timestamp('processed_at', { withTimezone: true }),
    // The first time the mail got a result; processing it again keeps this time.
    first_processed_at: timestamp('first_processed_at', { withTimezone: true }),
    // Only a change made by a person counts; `ingest` and `process` leave it alone.
    version: integer('version').notNull().default(1),
    // What a person corrected. `parsed` and `equipment_id` keep what the machine read.
    manual_equipment_id: integer('manual_equipment_id').references(() => equipment.id),
    manual_edit: jsonb('manual_edit').$type<EmailManualEditV1>(),
    manual_edited_by: integer('manual_edited_by').references(() => users.id),
    manual_edited_at: timestamp('manual_edited_at', { withTimezone: true }),
    ignored_note: text('ignored_note'),
    ignored_by: integer('ignored_by').references(() => users.id),
    ignored_at: timestamp('ignored_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .$defaultFn(() => new Date()),
    updated_at: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    unique('email_message_gmail_message_id_unique').on(table.gmail_message_id),
    check(
      'email_message_state_check',
      sql`${table.state} IN ('MOI', 'BO_QUA', 'DA_PHAN_TICH', 'CHO_XAC_NHAN', 'HANG_DOI_TAY', 'TRUNG', 'DA_CAP_NHAT_TICKET', 'TMS_KHONG_KHOP', 'DA_TAO_TICKET', 'LOI')`,
    ),
    // `NULL IN (...)` is null and a CHECK accepts null, so each branch tests IS NOT NULL first.
    check(
      'email_message_reason_check',
      sql`(${table.state} = 'BO_QUA' AND ${table.reason} IS NOT NULL AND ${table.reason} IN ('RE_FW', 'NGUOI_GUI_LA', 'VONG_LAP', 'TU_CHOI_THU_CONG')) OR (${table.state} = 'HANG_DOI_TAY' AND ${table.reason} IS NOT NULL AND ${table.reason} IN ('KHONG_KHOP_MAU', 'THIEU_TRUONG_BAT_BUOC', 'BUOC_TMS_LA', 'LOAI_LOI_CAN_DUYET', 'KHONG_TIM_THAY_THIET_BI', 'NHIEU_THIET_BI', 'KHAC_KHACH_HANG', 'XAC_THUC_THAT_BAI', 'LOI_HE_THONG')) OR (${table.state} NOT IN ('BO_QUA', 'HANG_DOI_TAY') AND ${table.reason} IS NULL)`,
    ),
    check('email_message_sender_check', sql`${table.sender} = lower(${table.sender})`),
    check(
      'email_message_last_error_check',
      sql`${table.last_error} IN ('EML_FETCH_FAILED', 'EML_STORE_FAILED', 'EML_READ_FAILED', 'PARSE_FAILED', 'PROCESS_FAILED')`,
    ),
    check('email_message_version_check', sql`${table.version} >= 1`),
    check(
      'email_message_eml_deleted_at_check',
      sql`${table.eml_deleted_at} IS NULL OR ${table.eml_path} IS NULL`,
    ),
    // Each side is a plain boolean, never null, so these checks cannot pass by being null.
    check(
      'email_message_manual_edited_at_check',
      sql`(${table.manual_edit} IS NULL) = (${table.manual_edited_at} IS NULL)`,
    ),
    check(
      'email_message_manual_equipment_id_check',
      sql`${table.manual_equipment_id} IS NULL OR ${table.manual_edit} IS NOT NULL`,
    ),
    check(
      'email_message_ignored_note_check',
      sql`(${table.ignored_at} IS NULL) = (${table.ignored_note} IS NULL)`,
    ),
    check(
      'email_message_ignored_reason_check',
      sql`(${table.reason} IS NOT DISTINCT FROM 'TU_CHOI_THU_CONG') = (${table.ignored_at} IS NOT NULL)`,
    ),
    index('email_message_customer_id_reference_no_received_at_idx').on(
      table.customer_id,
      table.reference_no,
      table.received_at,
    ),
    // Not unique: a forged message can reuse the Message-ID of a real one.
    index('email_message_customer_id_rfc_message_id_idx').on(
      table.customer_id,
      table.rfc_message_id,
    ),
    index('email_message_equipment_id_fault_start_time_idx').on(
      table.equipment_id,
      table.fault_start_time,
    ),
    index('email_message_state_received_at_idx').on(table.state, table.received_at),
    index('email_message_template_id_received_at_idx').on(table.template_id, table.received_at),
    // `nullsFirst` is what a plain `ORDER BY … DESC` means; Drizzle writes `NULLS LAST` without it.
    index('email_message_received_at_id_idx').on(
      table.received_at.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
    index('email_message_manual_equipment_id_idx').on(table.manual_equipment_id),
    index('email_message_head_email_id_idx').on(table.head_email_id),
  ],
);

/** One row for each mail source. The worker writes it, and the API only reads it. */
export const mailSourceStates = pgTable(
  'mail_source_state',
  {
    source: text('source').primaryKey(),
    first_started_at: timestamp('first_started_at', { withTimezone: true }).notNull(),
    // Also written during a long scan, so an old value means that the worker has stopped.
    last_started_at: timestamp('last_started_at', { withTimezone: true }).notNull(),
    last_success_at: timestamp('last_success_at', { withTimezone: true }),
    last_error: text('last_error').$type<MailSourceErrorCode>(),
    last_error_at: timestamp('last_error_at', { withTimezone: true }),
    // Scans that failed in a row.
    failure_count: integer('failure_count').notNull().default(0),
  },
  (table) => [
    check('mail_source_state_source_check', sql`${table.source} ~ '^[a-z0-9][a-z0-9-]{0,30}$'`),
    check(
      'mail_source_state_last_error_check',
      sql`${table.last_error} IN ('MAILBOX_AUTH_FAILED', 'MAILBOX_UNREACHABLE', 'MAILBOX_LIST_FAILED', 'MAILBOX_SETTLE_FAILED', 'MAIL_INGEST_FAILED')`,
    ),
    check(
      'mail_source_state_last_error_at_check',
      sql`(${table.last_error} IS NULL) = (${table.last_error_at} IS NULL)`,
    ),
    check('mail_source_state_failure_count_check', sql`${table.failure_count} >= 0`),
  ],
);

/** What a person found right and wrong in the reading of one mail (D28). One row for each mail. */
export const emailReviews = pgTable(
  'email_review',
  {
    email_id: integer('email_id')
      .primaryKey()
      .references(() => emailMessages.id),
    // The reading that was reviewed. Another one now means that the mail has to be reviewed again.
    reading_hash: text('reading_hash').notNull(),
    // `jsonb` does not keep the order of the keys: rebuild it before comparing or logging.
    correct: jsonb('correct').$type<Record<ReviewField, boolean>>().notNull(),
    note: text('note'),
    version: integer('version').notNull().default(1),
    reviewed_by: integer('reviewed_by')
      .notNull()
      .references(() => users.id),
    reviewed_at: timestamp('reviewed_at', { withTimezone: true }).notNull(),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .$defaultFn(() => new Date()),
    updated_at: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    check('email_review_version_check', sql`${table.version} >= 1`),
    check('email_review_reading_hash_check', sql`${table.reading_hash} ~ '^[0-9a-f]{64}$'`),
  ],
);

export type EmailTemplateRow = typeof emailTemplates.$inferSelect;
export type EmailMessageRow = typeof emailMessages.$inferSelect;
export type MailSourceStateRow = typeof mailSourceStates.$inferSelect;
export type EmailReviewRow = typeof emailReviews.$inferSelect;
