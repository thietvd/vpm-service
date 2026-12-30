import type { UserLocale } from '@vpm/shared';
import pg from 'pg';
import type { Db } from '../../src/db/client.js';
import { hashPassword } from '../../src/modules/m1-platform/core/password.js';
import { users } from '../../src/modules/m1-platform/schema.js';

export interface InsertTestUserOptions {
  username: string;
  password?: string;
  full_name?: string;
  email?: string | null;
  phone?: string | null;
  locale?: UserLocale;
  must_change_password?: boolean;
  all_stations?: boolean;
  team_id?: number | null;
  customer_id?: number | null;
  locked?: boolean;
  failed_login_count?: number;
  locked_until?: Date | null;
}

export interface InsertedTestUser {
  id: number;
  username: string;
  password: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  locale: UserLocale;
}

function isPgErrorSource(value: unknown): value is { code?: unknown } {
  if (value instanceof pg.DatabaseError) {
    return true;
  }
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const rec = value as { severity?: unknown; routine?: unknown };
  return typeof rec.severity === 'string' || typeof rec.routine === 'string';
}

function safePgErrorCode(err: unknown): string {
  const candidates = [err, (err as { cause?: unknown } | null | undefined)?.cause];
  for (const candidate of candidates) {
    if (
      isPgErrorSource(candidate) &&
      typeof candidate.code === 'string' &&
      /^[0-9A-Z]{5}$/.test(candidate.code)
    ) {
      return ` (code=${candidate.code})`;
    }
  }
  return '';
}

export async function insertTestUser(
  db: Db,
  opts: InsertTestUserOptions,
): Promise<InsertedTestUser> {
  const normalizedUsername = opts.username.normalize('NFC').trim().toLowerCase();
  const plainPassword = opts.password ?? 'ValidPassword#2026';
  const passwordHash = await hashPassword(plainPassword);
  const now = new Date();
  const fullName = opts.full_name ?? `User ${normalizedUsername}`;
  const email = opts.email === undefined ? null : opts.email;
  const phone = opts.phone === undefined ? null : opts.phone;
  const locale: UserLocale = opts.locale ?? 'vi';

  let created: { id: number } | undefined;
  try {
    [created] = await db
      .insert(users)
      .values({
        username: normalizedUsername,
        full_name: fullName,
        email,
        phone,
        password_hash: passwordHash,
        must_change_password: opts.must_change_password ?? false,
        all_stations: opts.all_stations ?? false,
        team_id: opts.team_id ?? null,
        customer_id: opts.customer_id ?? null,
        locked: opts.locked ?? false,
        failed_login_count: opts.failed_login_count ?? 0,
        locked_until: opts.locked_until ?? null,
        locale,
        created_at: now,
        created_by: null,
        updated_at: now,
        updated_by: null,
      })
      .returning({ id: users.id });
  } catch (err) {
    // eslint-disable-next-line preserve-caught-error -- intentionally omit cause so Drizzle bind values (password_hash) are never printed
    throw new Error(`insertTestUser: insert failed${safePgErrorCode(err)}`);
  }

  if (!created) {
    throw new Error('Failed to insert test user');
  }

  return {
    id: created.id,
    username: normalizedUsername,
    password: plainPassword,
    full_name: fullName,
    email,
    phone,
    locale,
  };
}

export interface BulkTestUserInput {
  username: string;
  passwordHash: string;
  full_name?: string;
  locale?: UserLocale;
  must_change_password?: boolean;
  all_stations?: boolean;
  locked?: boolean;
  failed_login_count?: number;
  locked_until?: Date | null;
}

/** Inserts multiple test users sharing a pre-computed password hash, stripping Drizzle params on error. */
export async function insertTestUsersBulk(
  db: Db,
  items: readonly BulkTestUserInput[],
): Promise<Array<{ id: number; username: string }>> {
  if (items.length === 0) {
    return [];
  }
  const now = new Date();
  const rows = items.map((item) => {
    const normalizedUsername = item.username.normalize('NFC').trim().toLowerCase();
    return {
      username: normalizedUsername,
      full_name: item.full_name ?? `User ${normalizedUsername}`,
      email: null,
      phone: null,
      password_hash: item.passwordHash,
      must_change_password: item.must_change_password ?? false,
      all_stations: item.all_stations ?? false,
      team_id: null,
      customer_id: null,
      locked: item.locked ?? false,
      failed_login_count: item.failed_login_count ?? 0,
      locked_until: item.locked_until ?? null,
      locale: item.locale ?? ('vi' as const),
      created_at: now,
      created_by: null,
      updated_at: now,
      updated_by: null,
    };
  });

  try {
    return await db
      .insert(users)
      .values(rows)
      .returning({ id: users.id, username: users.username });
  } catch (err) {
    // eslint-disable-next-line preserve-caught-error -- intentionally omit cause so Drizzle bind values (password_hash) are never printed
    throw new Error(`insertTestUsersBulk: insert failed${safePgErrorCode(err)}`);
  }
}

export function extractSessionCookie(setCookieHeader: string | string[] | undefined): {
  rawHeader: string;
  cookiePair: string;
  token: string;
} {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : typeof setCookieHeader === 'string'
      ? [setCookieHeader]
      : [];
  const sessionHeader = list.find((item) => item.startsWith('vpm_session='));
  if (!sessionHeader) {
    const names = list.map((header) => /^([^=;\s]+)=/.exec(header)?.[1] ?? '<invalid>');
    throw new Error(
      `Expected Set-Cookie header with vpm_session, got ${list.length} cookies (${names.join(', ')})`,
    );
  }
  const cookiePair = sessionHeader.split(';')[0] ?? '';
  const token = decodeURIComponent(cookiePair.slice('vpm_session='.length));
  return { rawHeader: sessionHeader, cookiePair, token };
}

export function parseCookieAttributes(rawHeader: string): string[] {
  return rawHeader
    .split(';')
    .slice(1)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}
