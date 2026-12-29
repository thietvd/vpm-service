import {
  API_ERROR_CODES,
  M1_ROLE_ERROR_CODES,
  M1_STATION_ERROR_CODES,
  M1_TEAM_ERROR_CODES,
  M1_USER_ERROR_CODES,
  M3_EQUIPMENT_ERROR_CODES,
} from '@vpm/shared';
import type { Server } from 'node:http';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { expect } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { Db } from '../../src/db/client.js';
import { roles, stations, teams, users } from '../../src/modules/m1-platform/schema.js';
import {
  branches,
  contacts,
  customerConfigs,
  customers,
} from '../../src/modules/m2-customers/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { awaitSensitiveRequest, getAuditRowsAfter, getMaxAuditId } from './writer-verification.js';

export type VersionedTable =
  | 'station'
  | 'team'
  | 'user'
  | 'role'
  | 'customer'
  | 'branch'
  | 'contact'
  | 'equipment';

const TABLES = {
  station: stations,
  team: teams,
  user: users,
  role: roles,
  customer: customers,
  branch: branches,
  contact: contacts,
  equipment,
};

/**
 * Current `version` of a record. Call it BEFORE opening a blocking transaction: PGlite has a
 * single connection, so reading while another transaction is held never returns.
 */
export async function versionOf(db: Db, table: VersionedTable, id: number): Promise<number> {
  const target = TABLES[table];
  const [row] = await db
    .select({ version: target.version })
    .from(target)
    .where(eq(target.id, id))
    .limit(1);
  if (!row) {
    throw new Error(`versionOf: no "${table}" row with the given id`);
  }
  return row.version;
}

/** Current config version, or null when the customer still uses the unsaved default. */
export async function configVersionOf(db: Db, customerId: number): Promise<number | null> {
  const [row] = await db
    .select({ version: customerConfigs.version })
    .from(customerConfigs)
    .where(eq(customerConfigs.customer_id, customerId))
    .limit(1);
  return row?.version ?? null;
}

export interface ApiSession {
  cookie: string;
  csrfToken: string;
}

export interface ApiResult {
  status: number;
  body: unknown;
}

export async function sendJson(
  server: Server,
  session: ApiSession,
  method: 'get' | 'post' | 'put',
  path: string,
  body?: Record<string, unknown>,
): Promise<ApiResult> {
  const agent = request(server);
  const req = agent[method](`/api/v1${path}`)
    .set('Cookie', session.cookie)
    .set('X-CSRF-Token', session.csrfToken);
  const res = await awaitSensitiveRequest(
    `${method.toUpperCase()} request`,
    body === undefined ? req : req.send(body),
  );
  return { status: res.status, body: res.body as unknown };
}

const PRINTABLE_CODES: readonly string[] = [
  ...API_ERROR_CODES,
  ...M1_ROLE_ERROR_CODES,
  ...M1_STATION_ERROR_CODES,
  ...M1_TEAM_ERROR_CODES,
  ...M1_USER_ERROR_CODES,
  ...M3_EQUIPMENT_ERROR_CODES,
];

/** What a test may print about an error response: never text that the server did not fix. */
export interface SafeError {
  status: number;
  code: string | undefined;
  /** `other` also covers empty or null `details`. */
  details: 'none' | 'current_version' | 'other';
  currentVersion: number | null | undefined;
}

export function errorOf(res: ApiResult): SafeError {
  const body = (res.body ?? {}) as { code?: unknown; details?: Record<string, unknown> | null };
  const keys = Object.keys(body.details ?? {});
  const current = body.details?.['current_version'];
  // Printed values come from fixed lists or are small counters, never free text of the response.
  const knownCode = PRINTABLE_CODES.find((known) => known === body.code);
  const isSmallVersion =
    Number.isInteger(current) && (current as number) >= 1 && (current as number) < 1000;
  return {
    status: res.status,
    code: res.status >= 400 ? (knownCode ?? '(unknown code)') : undefined,
    details:
      body.details === undefined
        ? 'none'
        : keys.length === 1 && keys[0] === 'current_version'
          ? 'current_version'
          : 'other',
    currentVersion: current === null || isSmallVersion ? (current as number | null) : undefined,
  };
}

export function staleVersion(currentVersion: number | null): SafeError {
  return { status: 409, code: 'STALE_VERSION', details: 'current_version', currentVersion };
}

/** An error without `details`, so nothing (such as `current_version`) leaks. */
export function errorWithoutDetails(status: number, code: string): SafeError {
  return { status, code, details: 'none', currentVersion: undefined };
}

/** V-A1: the response of the POST itself already carries version 1. */
export function expectCreatedAtVersionOne(created: { version: number }): void {
  expect(created.version, 'version in the POST response').toBe(1);
}

type VersionedDto = Record<string, unknown> & { version: number };

export interface VersionedRecord {
  /** `audit_log.entity_id`. */
  entityId: number;
  /** PUT path without the `/api/v1` prefix. */
  path: string;
  /** The record as returned by each GET that exposes it (list, detail). */
  read(): Promise<VersionedDto[]>;
}

export interface VersionedCase {
  name: string;
  entity: string;
  /** Field that differs between `body(0)`, `body(1)` and `body(2)`. */
  field: string;
  /** Creates a new record through the API, with the content of `body(0)`. */
  create(): Promise<VersionedRecord>;
  /** Full PUT body without `base_version`. */
  body(variant: 0 | 1 | 2): Record<string, unknown>;
}

export interface VersionedContext {
  db: Db;
  server: Server;
  caller: ApiSession;
}

async function expectReadVersions(record: VersionedRecord, expected: number): Promise<void> {
  const versions = (await record.read()).map((dto) => dto.version);
  expect(versions.length).toBeGreaterThan(0);
  expect(versions).toEqual(versions.map(() => expected));
}

/** V-A1: create -> 1, edit -> 2, editing again from 1 -> 409 without writing anything. */
export async function checkVersionLifecycle(ctx: VersionedContext, c: VersionedCase) {
  const { db, server, caller } = ctx;
  const record = await c.create();
  await expectReadVersions(record, 1);

  const missing = await sendJson(server, caller, 'put', record.path, c.body(1));
  expect(errorOf(missing)).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
  await expectReadVersions(record, 1);

  const saved = await sendJson(server, caller, 'put', record.path, {
    ...c.body(1),
    base_version: 1,
  });
  expect(saved.status).toBe(200);
  expect((saved.body as VersionedDto).version).toBe(2);
  await expectReadVersions(record, 2);

  const dataBefore = JSON.stringify(await record.read());
  const auditBefore = await getMaxAuditId(db);
  const stale = await sendJson(server, caller, 'put', record.path, {
    ...c.body(2),
    base_version: 1,
  });
  expect(errorOf(stale)).toEqual(staleVersion(2));
  expectSafe(
    JSON.stringify(await record.read()) === dataBefore,
    'A rejected PUT must not change the record',
  );
  expect(await getMaxAuditId(db)).toBe(auditBefore);
}

/** V-A2: an identical PUT neither bumps nor logs, but a stale base still wins over "unchanged". */
export async function checkUnchangedPut(ctx: VersionedContext, c: VersionedCase) {
  const { db, server, caller } = ctx;
  const record = await c.create();
  const auditBefore = await getMaxAuditId(db);

  const same = await sendJson(server, caller, 'put', record.path, {
    ...c.body(0),
    base_version: 1,
  });
  expect(same.status).toBe(200);
  expect((same.body as VersionedDto).version).toBe(1);

  const stale = await sendJson(server, caller, 'put', record.path, {
    ...c.body(0),
    base_version: 2,
  });
  expect(errorOf(stale)).toEqual(staleVersion(1));
  await expectReadVersions(record, 1);
  expect(await getMaxAuditId(db)).toBe(auditBefore);
}

/**
 * V-A7: two concurrent PUTs from the same version. Pass two different sessions: requests that
 * share one are already queued by the session row lock, which would hide a missing check.
 */
export async function checkConcurrentPuts(
  ctx: VersionedContext,
  c: VersionedCase,
  sessions: readonly [ApiSession, ApiSession],
) {
  const record = await c.create();
  const bodies = [c.body(1), c.body(2)] as const;
  const results = await Promise.all(
    bodies.map((body, i) =>
      sendJson(ctx.server, sessions[i]!, 'put', record.path, { ...body, base_version: 1 }),
    ),
  );
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);

  const winner = results.findIndex((r) => r.status === 200);
  expect(errorOf(results[1 - winner]!)).toEqual(staleVersion(2));
  await expectReadVersions(record, 2);
  const wanted = JSON.stringify(bodies[winner]![c.field]);
  expectSafe(
    (await record.read()).every((dto) => JSON.stringify(dto[c.field]) === wanted),
    'The stored record must be the one sent by the winner',
  );
}

/** V-A9: creating and editing writes the usual audit rows but never one for `version`. */
export async function checkVersionNotAudited(ctx: VersionedContext, c: VersionedCase) {
  const auditStart = await getMaxAuditId(ctx.db);
  const record = await c.create();
  const auditCreated = await getMaxAuditId(ctx.db);
  const saved = await sendJson(ctx.server, ctx.caller, 'put', record.path, {
    ...c.body(1),
    base_version: 1,
  });
  expect(saved.status).toBe(200);

  const rows = await getAuditRowsAfter(ctx.db, auditStart, {
    entity: c.entity,
    entityId: String(record.entityId),
  });
  const createdFields = rows.filter((r) => r.id <= auditCreated).map((r) => r.field);
  const editedFields = rows.filter((r) => r.id > auditCreated).map((r) => r.field);
  expect(createdFields).toContain(c.field);
  expect(editedFields).toEqual([c.field]);
  expect(createdFields).not.toContain('version');
}
