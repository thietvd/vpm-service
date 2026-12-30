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
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { branches, customers } from '../m2-customers/schema.js';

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
    team_id: integer('team_id').references((): AnyPgColumn => teams.id),
    customer_id: integer('customer_id').references(() => customers.id),
    locked: boolean('locked').notNull().default(false),
    failed_login_count: integer('failed_login_count').notNull().default(0),
    locked_until: timestamp('locked_until', { withTimezone: true }),
    last_login_at: timestamp('last_login_at', { withTimezone: true }),
    locale: text('locale').notNull().default('vi'),
    version: integer('version').notNull().default(1),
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
    check('user_version_check', sql`${table.version} >= 1`),
    index('user_team_id_idx').on(table.team_id),
    index('user_customer_id_idx').on(table.customer_id),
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
    client_type: text('client_type').notNull(),
    created_at: timestamp('created_at', { withTimezone: true }).notNull(),
    last_seen_at: timestamp('last_seen_at', { withTimezone: true }).notNull(),
    expires_at: timestamp('expires_at', { withTimezone: true }).notNull(),
    revoked_at: timestamp('revoked_at', { withTimezone: true }),
    ip: text('ip'),
    user_agent: text('user_agent'),
  },
  (table) => [
    check('user_session_client_type_check', sql`${table.client_type} IN ('WEB', 'APP')`),
    index('user_session_user_id_idx').on(table.user_id),
  ],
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

export const roles = pgTable(
  'role',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    code: text('code').notNull().unique(),
    name_vi: text('name_vi').notNull(),
    name_en: text('name_en').notNull(),
    version: integer('version').notNull().default(1),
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
    check('role_code_format_check', sql`${table.code} ~ '^[A-Z][A-Z0-9_]{1,31}$'`),
    check('role_version_check', sql`${table.version} >= 1`),
  ],
);

export const rolePermissions = pgTable(
  'role_permission',
  {
    role_id: integer('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permission: text('permission').notNull(),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .$defaultFn(() => new Date()),
    created_by: integer('created_by'),
    updated_at: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .$defaultFn(() => new Date()),
    updated_by: integer('updated_by'),
  },
  (table) => [primaryKey({ columns: [table.role_id, table.permission] })],
);

export const userRoles = pgTable(
  'user_role',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id),
    role_id: integer('role_id')
      .notNull()
      .references(() => roles.id),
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
    primaryKey({ columns: [table.user_id, table.role_id] }),
    index('user_role_role_id_idx').on(table.role_id),
  ],
);

export const stations = pgTable(
  'station',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    parent_id: integer('parent_id').references((): AnyPgColumn => stations.id),
    name: text('name').notNull(),
    type: text('type').notNull(),
    province: text('province'),
    city: text('city'),
    active: boolean('active').notNull().default(true),
    version: integer('version').notNull().default(1),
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
    check('station_type_check', sql`${table.type} IN ('OPT', 'BRANCH')`),
    check(
      'station_no_self_parent_check',
      sql`${table.parent_id} IS NULL OR ${table.parent_id} <> ${table.id}`,
    ),
    check('station_version_check', sql`${table.version} >= 1`),
    index('station_parent_id_idx').on(table.parent_id),
  ],
);

export const userStations = pgTable(
  'user_station',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id),
    station_id: integer('station_id')
      .notNull()
      .references(() => stations.id),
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
    primaryKey({ columns: [table.user_id, table.station_id] }),
    index('user_station_station_id_idx').on(table.station_id),
  ],
);

export const userBranches = pgTable(
  'user_branch',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id),
    branch_id: integer('branch_id')
      .notNull()
      .references(() => branches.id),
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
    primaryKey({ columns: [table.user_id, table.branch_id] }),
    index('user_branch_branch_id_idx').on(table.branch_id),
  ],
);

export const teams = pgTable(
  'team',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    station_id: integer('station_id')
      .notNull()
      .references(() => stations.id),
    name: text('name').notNull(),
    lead_user_id: integer('lead_user_id')
      .notNull()
      .references((): AnyPgColumn => users.id),
    active: boolean('active').notNull().default(true),
    version: integer('version').notNull().default(1),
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
    check('team_version_check', sql`${table.version} >= 1`),
    index('team_station_id_idx').on(table.station_id),
    index('team_lead_user_id_idx').on(table.lead_user_id),
  ],
);

export const catalogs = pgTable(
  'catalog',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    group: text('group').notNull(),
    code: text('code').notNull(),
    parent_code: text('parent_code'),
    label_vi: text('label_vi').notNull(),
    label_en: text('label_en').notNull(),
    sort: integer('sort').notNull().default(0),
    active: boolean('active').notNull().default(true),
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
    uniqueIndex('catalog_group_code_lower_idx').on(table.group, sql`lower(${table.code})`),
    check('catalog_code_format_check', sql`${table.code} ~ '^[A-Za-z0-9_.-]{1,40}$'`),
    index('catalog_group_sort_idx').on(table.group, table.sort),
  ],
);
