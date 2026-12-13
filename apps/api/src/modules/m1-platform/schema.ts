import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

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
