import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { stations } from '../m1-platform/schema.js';
import { customers } from '../m2-customers/schema.js';

export const slaLevels = pgTable(
  'sla_level',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    name: text('name').notNull(),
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
    uniqueIndex('sla_level_name_lower_idx').on(sql`lower(${table.name})`),
    check('sla_level_name_non_empty_check', sql`char_length(btrim(${table.name})) > 0`),
  ],
);

export const slaCommitments = pgTable(
  'sla_commitment',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    sla_level_id: integer('sla_level_id')
      .notNull()
      .references(() => slaLevels.id),
    with_part: boolean('with_part').notNull(),
    response_hours: numeric('response_hours', {
      precision: 6,
      scale: 2,
      mode: 'number',
    }).notNull(),
    handling_hours: numeric('handling_hours', {
      precision: 6,
      scale: 2,
      mode: 'number',
    }).notNull(),
    tat_hours: numeric('tat_hours', {
      precision: 6,
      scale: 2,
      mode: 'number',
    }).notNull(),
    early_arrival_warn_minutes: integer('early_arrival_warn_minutes'),
    version: integer('version').notNull(),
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
    unique('sla_commitment_level_with_part_version_unique').on(
      table.sla_level_id,
      table.with_part,
      table.version,
    ),
    check('sla_commitment_version_check', sql`${table.version} >= 1`),
    check(
      'sla_commitment_response_hours_check',
      sql`${table.response_hours} > 0 AND ${table.response_hours} <= 1000`,
    ),
    check(
      'sla_commitment_handling_hours_check',
      sql`${table.handling_hours} > 0 AND ${table.handling_hours} <= 1000`,
    ),
    check(
      'sla_commitment_tat_hours_check',
      sql`${table.tat_hours} > 0 AND ${table.tat_hours} <= 1000`,
    ),
    check(
      'sla_commitment_early_arrival_warn_check',
      sql`${table.early_arrival_warn_minutes} IS NULL OR ${table.early_arrival_warn_minutes} > 0`,
    ),
  ],
);

export const workCalendars = pgTable(
  'work_calendar',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    customer_id: integer('customer_id').references(() => customers.id),
    station_id: integer('station_id').references(() => stations.id),
    weekday_start: text('weekday_start').notNull(),
    weekday_end: text('weekday_end').notNull(),
    saturday_start: text('saturday_start'),
    saturday_end: text('saturday_end'),
    sunday_start: text('sunday_start'),
    sunday_end: text('sunday_end'),
    timezone: text('timezone').notNull().default('+07:00'),
    version: integer('version').notNull(),
    effective_from: timestamp('effective_from', { withTimezone: true }).notNull(),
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
    unique('work_calendar_scope_version_unique')
      .on(table.customer_id, table.station_id, table.version)
      .nullsNotDistinct(),
    check('work_calendar_version_check', sql`${table.version} >= 1`),
    check('work_calendar_timezone_check', sql`${table.timezone} = '+07:00'`),
    check(
      'work_calendar_weekday_check',
      sql`${table.weekday_start} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${table.weekday_end} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${table.weekday_end} > ${table.weekday_start}`,
    ),
    check(
      'work_calendar_saturday_pair_check',
      sql`(${table.saturday_start} IS NULL AND ${table.saturday_end} IS NULL) OR (${table.saturday_start} IS NOT NULL AND ${table.saturday_end} IS NOT NULL AND ${table.saturday_start} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${table.saturday_end} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${table.saturday_end} > ${table.saturday_start})`,
    ),
    check(
      'work_calendar_sunday_pair_check',
      sql`(${table.sunday_start} IS NULL AND ${table.sunday_end} IS NULL) OR (${table.sunday_start} IS NOT NULL AND ${table.sunday_end} IS NOT NULL AND ${table.sunday_start} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${table.sunday_end} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${table.sunday_end} > ${table.sunday_start})`,
    ),
    index('work_calendar_lookup_idx').on(
      table.customer_id,
      table.station_id,
      table.effective_from,
      table.version,
    ),
    index('work_calendar_station_id_idx').on(table.station_id),
  ],
);

export const holidays = pgTable(
  'holiday',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    calendar_id: integer('calendar_id')
      .notNull()
      .references(() => workCalendars.id),
    date: date('date', { mode: 'string' }).notNull(),
    name: text('name').notNull(),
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
    unique('holiday_calendar_id_date_unique').on(table.calendar_id, table.date),
    check('holiday_name_non_empty_check', sql`char_length(btrim(${table.name})) > 0`),
  ],
);

export const slaConfigs = pgTable(
  'sla_config',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    customer_id: integer('customer_id')
      .notNull()
      .references(() => customers.id),
    feedback_threshold_minutes: integer('feedback_threshold_minutes').notNull().default(30),
    early_arrival_warn_minutes: integer('early_arrival_warn_minutes').notNull().default(180),
    subtract_pause: boolean('subtract_pause').notNull().default(false),
    running_hours_per_day: numeric('running_hours_per_day', {
      precision: 4,
      scale: 2,
      mode: 'number',
    })
      .notNull()
      .default(13),
    rule_version: integer('rule_version').notNull(),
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
    unique('sla_config_customer_id_rule_version_unique').on(table.customer_id, table.rule_version),
    check('sla_config_rule_version_check', sql`${table.rule_version} >= 1`),
    check('sla_config_feedback_threshold_check', sql`${table.feedback_threshold_minutes} > 0`),
    check('sla_config_early_arrival_warn_check', sql`${table.early_arrival_warn_minutes} > 0`),
    check(
      'sla_config_running_hours_check',
      sql`${table.running_hours_per_day} > 0 AND ${table.running_hours_per_day} <= 24`,
    ),
  ],
);
