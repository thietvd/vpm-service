import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';
import { stations } from '../m1-platform/schema.js';
import { branches, contacts, customers } from '../m2-customers/schema.js';
import { slaLevels } from '../m4-sla-config/schema.js';

const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array | string }>({
  dataType() {
    return 'bytea';
  },
  toDriver(value: Buffer): Buffer {
    return value;
  },
  fromDriver(value: Buffer | Uint8Array | string): Buffer {
    if (Buffer.isBuffer(value)) {
      return value;
    }
    if (value instanceof Uint8Array) {
      return Buffer.from(value);
    }
    if (typeof value === 'string' && value.startsWith('\\x')) {
      return Buffer.from(value.slice(2), 'hex');
    }
    return Buffer.from(value);
  },
});

export const equipment = pgTable(
  'equipment',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    serial_no: text('serial_no').notNull(),
    terminal_no: text('terminal_no'),
    equipment_type: text('equipment_type').notNull(),
    model: text('model'),
    manufacturer: text('manufacturer'),
    distributor: text('distributor'),
    customer_id: integer('customer_id')
      .notNull()
      .references(() => customers.id),
    branch_id: integer('branch_id').references(() => branches.id),
    station_id: integer('station_id')
      .notNull()
      .references(() => stations.id),
    equipment_status: text('equipment_status'),
    service_status: text('service_status'),
    sla_level_id: integer('sla_level_id').references(() => slaLevels.id),
    contract_no: text('contract_no'),
    install_date: date('install_date', { mode: 'string' }),
    service_date: date('service_date', { mode: 'string' }),
    relocation_date: date('relocation_date', { mode: 'string' }),
    manufacture_date: date('manufacture_date', { mode: 'string' }),
    ship_date: date('ship_date', { mode: 'string' }),
    warranty_start: date('warranty_start', { mode: 'string' }),
    warranty_end: date('warranty_end', { mode: 'string' }),
    software_version: text('software_version'),
    firmware_version: text('firmware_version'),
    os: text('os'),
    os_version: text('os_version'),
    note: text('note'),
    bios_password_enc: bytea('bios_password_enc'),
    list_price: numeric('list_price', { precision: 14, scale: 2, mode: 'number' }),
    sales_price: numeric('sales_price', { precision: 14, scale: 2, mode: 'number' }),
    settlement_price: numeric('settlement_price', { precision: 14, scale: 2, mode: 'number' }),
    cost_price: numeric('cost_price', { precision: 14, scale: 2, mode: 'number' }),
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
    unique('equipment_serial_no_unique').on(table.serial_no),
    check('equipment_serial_no_non_empty_check', sql`char_length(btrim(${table.serial_no})) > 0`),
    check(
      'equipment_list_price_check',
      sql`${table.list_price} IS NULL OR ${table.list_price} >= 0`,
    ),
    check(
      'equipment_sales_price_check',
      sql`${table.sales_price} IS NULL OR ${table.sales_price} >= 0`,
    ),
    check(
      'equipment_settlement_price_check',
      sql`${table.settlement_price} IS NULL OR ${table.settlement_price} >= 0`,
    ),
    check(
      'equipment_cost_price_check',
      sql`${table.cost_price} IS NULL OR ${table.cost_price} >= 0`,
    ),
    check('equipment_version_check', sql`${table.version} >= 1`),
    index('equipment_terminal_no_idx').on(table.terminal_no),
    index('equipment_station_id_idx').on(table.station_id),
    index('equipment_customer_id_idx').on(table.customer_id),
    index('equipment_branch_id_idx').on(table.branch_id),
    index('equipment_sla_level_id_idx').on(table.sla_level_id),
    index('equipment_type_idx').on(table.equipment_type),
  ],
);

export const equipmentModules = pgTable(
  'equipment_module',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    equipment_id: integer('equipment_id')
      .notNull()
      .references(() => equipment.id),
    parent_id: integer('parent_id'),
    sparepart_code: text('sparepart_code').notNull(),
    description: text('description'),
    brand: text('brand'),
    model_type: text('model_type'),
    serial_no: text('serial_no'),
    factory_serial_no: text('factory_serial_no'),
    hardware_version: text('hardware_version'),
    software_version: text('software_version'),
    made_date: date('made_date', { mode: 'string' }),
    warranty_start: date('warranty_start', { mode: 'string' }),
    warranty_end: date('warranty_end', { mode: 'string' }),
    ticket_id: integer('ticket_id'),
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
    unique('equipment_module_equipment_id_id_unique').on(table.equipment_id, table.id),
    foreignKey({
      name: 'equipment_module_same_equipment_parent_fk',
      columns: [table.equipment_id, table.parent_id],
      foreignColumns: [table.equipment_id, table.id],
    }),
    check(
      'equipment_module_no_self_parent_check',
      sql`${table.parent_id} IS NULL OR ${table.parent_id} <> ${table.id}`,
    ),
    index('equipment_module_equipment_id_idx').on(table.equipment_id),
    index('equipment_module_parent_id_idx').on(table.parent_id),
  ],
);

export const equipmentContacts = pgTable(
  'equipment_contact',
  {
    equipment_id: integer('equipment_id')
      .notNull()
      .references(() => equipment.id),
    contact_id: integer('contact_id')
      .notNull()
      .references(() => contacts.id),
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
    primaryKey({ columns: [table.equipment_id, table.contact_id] }),
    index('equipment_contact_contact_id_idx').on(table.contact_id),
  ],
);
