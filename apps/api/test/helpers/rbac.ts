import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { Server } from 'node:http';
import type { Db } from '../../src/db/client.js';
import { roles, stations, userRoles, userStations } from '../../src/modules/m1-platform/schema.js';
import { customers } from '../../src/modules/m2-customers/schema.js';
import {
  extractSessionCookie,
  insertTestUser,
  type InsertTestUserOptions,
  type InsertedTestUser,
} from './test-user.js';
import { awaitSensitiveRequest } from './writer-verification.js';

export interface LoggedInTestUser extends InsertedTestUser {
  cookie: string;
  csrfToken: string;
}

export async function assignRolesToUser(
  db: Db,
  userId: number,
  roleCodes: string[],
): Promise<void> {
  if (roleCodes.length === 0) {
    return;
  }
  const now = new Date();
  for (const code of roleCodes) {
    const [role] = await db.select().from(roles).where(eq(roles.code, code)).limit(1);
    if (!role) {
      throw new Error(`Role not found in test helper: ${code}`);
    }
    await db
      .insert(userRoles)
      .values({
        user_id: userId,
        role_id: role.id,
        created_at: now,
        created_by: null,
        updated_at: now,
        updated_by: null,
      })
      .onConflictDoNothing();
  }
}

export async function assignStationsToUser(
  db: Db,
  userId: number,
  stationIds: number[],
): Promise<void> {
  if (stationIds.length === 0) {
    return;
  }
  const now = new Date();
  for (const stationId of stationIds) {
    await db
      .insert(userStations)
      .values({
        user_id: userId,
        station_id: stationId,
        created_at: now,
        created_by: null,
        updated_at: now,
        updated_by: null,
      })
      .onConflictDoNothing();
  }
}

export async function insertTestStation(
  db: Db,
  opts: {
    name: string;
    type?: 'OPT' | 'BRANCH';
    parent_id?: number | null;
    province?: string | null;
    city?: string | null;
    active?: boolean;
  },
): Promise<{ id: number; name: string; parent_id: number | null }> {
  const now = new Date();
  const [created] = await db
    .insert(stations)
    .values({
      parent_id: opts.parent_id ?? null,
      name: opts.name,
      type: opts.type ?? 'OPT',
      province: opts.province ?? null,
      city: opts.city ?? null,
      active: opts.active ?? true,
      created_at: now,
      created_by: null,
      updated_at: now,
      updated_by: null,
    })
    .returning({ id: stations.id, name: stations.name, parent_id: stations.parent_id });
  if (!created) {
    throw new Error('Failed to insert test station');
  }
  return created;
}

export async function insertTestCustomer(
  db: Db,
  opts: {
    name?: string;
    register_address?: string;
    active?: boolean;
  } = {},
): Promise<{ id: number; name: string }> {
  const now = new Date();
  const [created] = await db
    .insert(customers)
    .values({
      name: opts.name ?? 'Test Bank',
      alias: null,
      register_address: opts.register_address ?? '1 Test Street',
      email: null,
      level: null,
      active: opts.active ?? true,
      created_at: now,
      created_by: null,
      updated_at: now,
      updated_by: null,
    })
    .returning({ id: customers.id, name: customers.name });
  if (!created) {
    throw new Error('Failed to insert test customer');
  }
  return created;
}

export async function createAndLoginUser(
  db: Db,
  server: Server,
  opts: InsertTestUserOptions & {
    roleCodes?: string[];
    stationIds?: number[];
    clientType?: 'WEB' | 'APP';
  },
): Promise<LoggedInTestUser> {
  const user = await insertTestUser(db, opts);
  if (opts.roleCodes && opts.roleCodes.length > 0) {
    await assignRolesToUser(db, user.id, opts.roleCodes);
  }
  if (opts.stationIds && opts.stationIds.length > 0) {
    await assignStationsToUser(db, user.id, opts.stationIds);
  }

  const loginReq = request(server).post('/api/v1/auth/login');
  if (opts.clientType !== undefined) {
    loginReq.set('X-VPM-Client', opts.clientType === 'APP' ? 'app' : 'web');
  }

  const res = await awaitSensitiveRequest(
    'Test login',
    loginReq.send({ username: user.username, password: user.password }),
  );

  if (res.status !== 200) {
    throw new Error(`Test login failed: HTTP ${res.status}`);
  }

  const { cookiePair } = extractSessionCookie(res.headers['set-cookie']);
  const csrfToken = (res.body as { user: { csrf_token: string } }).user.csrf_token;

  return {
    ...user,
    cookie: cookiePair,
    csrfToken,
  };
}
