import type { BankNotifyConfig, D10ReviewRule } from '@vpm/shared';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const customers = pgTable(
  'customer',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    name: text('name').notNull(),
    alias: text('alias'),
    register_address: text('register_address').notNull(),
    email: text('email'),
    level: text('level'),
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
    check(
      'customer_level_check',
      sql`${table.level} IS NULL OR ${table.level} IN ('VIP', 'MEDIUM', 'NORMAL')`,
    ),
    check('customer_version_check', sql`${table.version} >= 1`),
  ],
);

export const branches = pgTable(
  'branch',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    customer_id: integer('customer_id')
      .notNull()
      .references(() => customers.id),
    name: text('name').notNull(),
    address: text('address'),
    type: text('type'),
    cit_company: text('cit_company'),
    latitude: numeric('latitude', { precision: 9, scale: 6, mode: 'number' }),
    longitude: numeric('longitude', { precision: 9, scale: 6, mode: 'number' }),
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
    check(
      'branch_latitude_check',
      sql`${table.latitude} IS NULL OR (${table.latitude} >= -90 AND ${table.latitude} <= 90)`,
    ),
    check(
      'branch_longitude_check',
      sql`${table.longitude} IS NULL OR (${table.longitude} >= -180 AND ${table.longitude} <= 180)`,
    ),
    check('branch_version_check', sql`${table.version} >= 1`),
    index('branch_customer_id_idx').on(table.customer_id),
  ],
);

export const contacts = pgTable(
  'contact',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    customer_id: integer('customer_id')
      .notNull()
      .references(() => customers.id),
    name: text('name').notNull(),
    gender: text('gender').notNull(),
    title: text('title'),
    duty: text('duty'),
    office_phone: text('office_phone'),
    mobile_phone: text('mobile_phone').notNull(),
    home_phone: text('home_phone'),
    email: text('email'),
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
    check('contact_version_check', sql`${table.version} >= 1`),
    index('contact_customer_id_idx').on(table.customer_id),
  ],
);

// No signature_stage column per 15/12/2026 decision.
export const customerConfigs = pgTable(
  'customer_config',
  {
    customer_id: integer('customer_id')
      .primaryKey()
      .references(() => customers.id),
    bank_notify_config: jsonb('bank_notify_config').$type<BankNotifyConfig>().notNull(),
    d10_review_rules: jsonb('d10_review_rules').$type<D10ReviewRule[]>().notNull(),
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
  (table) => [check('customer_config_version_check', sql`${table.version} >= 1`)],
);
