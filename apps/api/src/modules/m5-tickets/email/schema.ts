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
import { customers } from '../../m2-customers/schema.js';
import { equipment } from '../../m3-equipment/schema.js';
import type { ParsedEmailV1 } from './parsed-email.js';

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
    // Null until the body has been fetched.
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
  ],
);

export type EmailTemplateRow = typeof emailTemplates.$inferSelect;
export type EmailMessageRow = typeof emailMessages.$inferSelect;
