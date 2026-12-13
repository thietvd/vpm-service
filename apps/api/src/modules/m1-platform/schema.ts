import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

export const auditLog = pgTable(
  'audit_log',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    entity: text('entity').notNull(),
    entity_id: text('entity_id').notNull(),
    field: text('field'),
    old_value: text('old_value'),
    new_value: text('new_value'),
    user_id: integer('user_id'),
    at: timestamp('at', { withTimezone: true }).notNull(),
    source: text('source').notNull(),
  },
  (table) => [
    check('audit_log_source_check', sql`${table.source} IN ('WEB', 'APP', 'SYSTEM', 'EMAIL')`),
    index('audit_log_entity_entity_id_at_idx').on(table.entity, table.entity_id, table.at),
  ],
);

export const users = pgTable(
  'user',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    username: text('username').notNull().unique(),
    full_name: text('full_name').notNull(),
    email: text('email'),
    phone: text('phone'),
    password_hash: text('password_hash').notNull(),
    must_change_password: boolean('must_change_password').notNull().default(false),
    all_stations: boolean('all_stations').notNull().default(false),
    team_id: integer('team_id'),
    customer_id: integer('customer_id'),
    locked: boolean('locked').notNull().default(false),
    failed_login_count: integer('failed_login_count').notNull().default(0),
    locked_until: timestamp('locked_until', { withTimezone: true }),
    last_login_at: timestamp('last_login_at', { withTimezone: true }),
    locale: text('locale').notNull().default('vi'),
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
    check('user_locale_check', sql`${table.locale} IN ('vi', 'en')`),
    check(
      'user_username_normalized_check',
      sql`${table.username} = lower(btrim(${table.username})) AND char_length(${table.username}) > 0`,
    ),
    check('user_failed_login_count_check', sql`${table.failed_login_count} >= 0`),
  ],
);

export const userSessions = pgTable(
  'user_session',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    token_hash: text('token_hash').notNull().unique(),
    csrf_token: text('csrf_token').notNull(),
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id),
    created_at: timestamp('created_at', { withTimezone: true }).notNull(),
    last_seen_at: timestamp('last_seen_at', { withTimezone: true }).notNull(),
    expires_at: timestamp('expires_at', { withTimezone: true }).notNull(),
    revoked_at: timestamp('revoked_at', { withTimezone: true }),
    ip: text('ip'),
    user_agent: text('user_agent'),
  },
  (table) => [index('user_session_user_id_idx').on(table.user_id)],
);

export const systemSettings = pgTable('system_setting', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  created_at: timestamp('created_at', { withTimezone: true })
    .notNull()
    .$defaultFn(() => new Date()),
  created_by: integer('created_by'),
  updated_at: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .$defaultFn(() => new Date()),
  updated_by: integer('updated_by'),
});

export const userPreferences = pgTable(
  'user_preference',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id),
    screen_code: text('screen_code').notNull(),
    columns_json: jsonb('columns_json').$type<string[]>().notNull(),
    filters_json: jsonb('filters_json').$type<Record<string, unknown>>().notNull(),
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
    unique('user_preference_user_id_screen_code_unique').on(table.user_id, table.screen_code),
  ],
);
