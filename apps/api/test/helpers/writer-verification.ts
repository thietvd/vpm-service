import type { Server } from 'node:http';
import type { Permission } from '@vpm/shared';
import { and, asc, eq, gt, sql, type Logger } from 'drizzle-orm';
import request from 'supertest';
import { expect } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';
import {
  auditLog,
  rolePermissions,
  roles,
  userSessions,
} from '../../src/modules/m1-platform/schema.js';
import { extractSessionCookie } from './test-user.js';

export const HAS_POSTGRES = Boolean(process.env['TEST_DATABASE_URL']);

export interface FreshLoginSession {
  cookie: string;
  csrfToken: string;
  sessionId: string;
}

export interface ObservedWaiter {
  pid: number;
  observedAt: number;
}

/**
 * Captures every SQL statement prepared inside `db.transaction` during `fn`.
 * Works on both PGlite and PostgreSQL.
 */
export async function captureTxSql(db: Db, fn: () => Promise<void>): Promise<string[]> {
  const capturedSql: string[] = [];
  const origTransaction = db.transaction.bind(db);
  db.transaction = ((cb: (tx: Db) => Promise<unknown>, cfg?: unknown) =>
    origTransaction(async (tx) => {
      const session = tx._.session as unknown as { logger: Logger };
      const origLogger = session.logger;
      session.logger = {
        logQuery(query, params) {
          capturedSql.push(query);
          origLogger.logQuery(query, params);
        },
      };
      try {
        return await cb(tx);
      } finally {
        session.logger = origLogger;
      }
    }, cfg as never)) as typeof db.transaction;

  try {
    await fn();
  } finally {
    db.transaction = origTransaction;
  }

  return capturedSql;
}

/**
 * Asserts that `verifyWriterInTx` executed in strict lock order without acquiring `RBAC_ADMIN`:
 *   lock_timeout -> "user" FOR SHARE -> "user_session" FOR UPDATE -> "role" ORDER BY id ASC FOR SHARE OF "role"
 * Optionally verifies that a subsequent business lock SQL statement ran AFTER role locking.
 */
export function expectWriterVerificationSql(
  capturedSql: readonly string[],
  opts?: {
    beforeSql?: RegExp;
    expectedCount?: number;
  },
): void {
  const lockTimeoutIndices: number[] = [];
  const userShareIndices: number[] = [];
  const sessionUpdateIndices: number[] = [];
  const roleShareIndices: number[] = [];

  for (let i = 0; i < capturedSql.length; i += 1) {
    const q = capturedSql[i]!;
    if (/set_config\('lock_timeout'/i.test(q)) {
      lockTimeoutIndices.push(i);
    }
    if (/from\s+"user"(?:\s|$)/i.test(q) && /for\s+share\b/i.test(q)) {
      userShareIndices.push(i);
    }
    if (/from\s+"user_session"(?:\s|$)/i.test(q) && /for\s+update\b/i.test(q)) {
      sessionUpdateIndices.push(i);
    }
    if (
      /from\s+"role"(?:\s|$)/i.test(q) &&
      /order\s+by\s+"role"\."id"\s+asc/i.test(q) &&
      /for\s+share\s+of\s+"role"/i.test(q)
    ) {
      roleShareIndices.push(i);
    }
    // Must NEVER acquire RBAC_ADMIN (1001, 0).
    expect(q).not.toMatch(/pg_advisory_xact_lock\s*\(\s*1001/i);
  }

  if (opts?.expectedCount !== undefined) {
    expect(roleShareIndices).toHaveLength(opts.expectedCount);
    expect(userShareIndices).toHaveLength(opts.expectedCount);
  } else {
    expect(lockTimeoutIndices.length).toBeGreaterThanOrEqual(1);
    expect(userShareIndices.length).toBeGreaterThanOrEqual(1);
    expect(sessionUpdateIndices.length).toBeGreaterThanOrEqual(1);
    expect(roleShareIndices.length).toBeGreaterThanOrEqual(1);
  }

  const lockTimeoutIdx = lockTimeoutIndices[0]!;
  const userShareIdx = userShareIndices[0]!;
  const sessionUpdateIdx = sessionUpdateIndices[0]!;
  const roleShareIdx = roleShareIndices[0]!;

  expect(userShareIdx).toBeGreaterThan(lockTimeoutIdx);
  expect(sessionUpdateIdx).toBeGreaterThan(userShareIdx);
  expect(roleShareIdx).toBeGreaterThan(sessionUpdateIdx);

  if (opts?.beforeSql) {
    const businessIdx = capturedSql.findIndex((q) => opts.beforeSql!.test(q));
    expect(businessIdx).toBeGreaterThan(roleShareIdx);
  }
}

export async function createCustomRole(
  db: Db,
  opts: {
    code: string;
    nameVi?: string;
    nameEn?: string;
    permissions: readonly Permission[];
  },
): Promise<{ id: number; code: string }> {
  const now = new Date();
  const [created] = await db
    .insert(roles)
    .values({
      code: opts.code,
      name_vi: opts.nameVi ?? opts.code,
      name_en: opts.nameEn ?? opts.code,
      created_at: now,
      updated_at: now,
    })
    .returning({ id: roles.id, code: roles.code });

  if (!created) {
    throw new Error(`Failed to create custom role ${opts.code}`);
  }

  if (opts.permissions.length > 0) {
    await db.insert(rolePermissions).values(
      opts.permissions.map((permission) => ({
        role_id: created.id,
        permission,
        created_at: now,
        updated_at: now,
      })),
    );
  }

  return created;
}

/**
 * Logs in fresh right before racing so AuthGuard's 60s last_seen_at throttle
 * does not interfere with lock points.
 */
export async function loginFresh(
  db: Db,
  server: Server,
  username: string,
  password: string,
): Promise<FreshLoginSession> {
  const res = await request(server).post('/api/v1/auth/login').send({ username, password });
  if (res.status !== 200) {
    throw new Error(
      `Fresh login failed for ${username}: ${res.status} ${JSON.stringify(res.body)}`,
    );
  }
  const { cookiePair } = extractSessionCookie(res.headers['set-cookie']);
  const csrfToken = (res.body as { user: { csrf_token: string } }).user.csrf_token;
  const userId = (res.body as { user: { id: number } }).user.id;

  const sessions = await db
    .select({ id: userSessions.id })
    .from(userSessions)
    .where(eq(userSessions.user_id, userId))
    .orderBy(asc(userSessions.created_at));
  const latest = sessions[sessions.length - 1];
  if (!latest) {
    throw new Error(`No session row found after login for ${username}`);
  }

  return {
    cookie: cookiePair,
    csrfToken,
    sessionId: latest.id,
  };
}

export async function getMaxAuditId(db: Db): Promise<number> {
  const res = await db.execute<{ max_id: number | string | null }>(
    sql`SELECT COALESCE(MAX(id), 0) AS max_id FROM "audit_log"`,
  );
  return Number(extractRows<{ max_id: number | string | null }>(res)[0]?.max_id ?? 0);
}

export async function getAuditRowsAfter(
  db: Db,
  afterId: number,
  filter?: {
    entity?: string;
    entityId?: string;
    userId?: number;
  },
): Promise<Array<typeof auditLog.$inferSelect>> {
  const conditions = [gt(auditLog.id, afterId)];
  if (filter?.entity !== undefined) {
    conditions.push(eq(auditLog.entity, filter.entity));
  }
  if (filter?.entityId !== undefined) {
    conditions.push(eq(auditLog.entity_id, filter.entityId));
  }
  if (filter?.userId !== undefined) {
    conditions.push(eq(auditLog.user_id, filter.userId));
  }
  return db
    .select()
    .from(auditLog)
    .where(and(...conditions))
    .orderBy(asc(auditLog.id));
}

export async function getBackendPid(tx: Db): Promise<number> {
  const res = await tx.execute<{ pid: number | string }>(sql`SELECT pg_backend_pid() AS pid`);
  const pid = extractRows<{ pid: number | string }>(res)[0]?.pid;
  if (pid === undefined) {
    throw new Error('Failed to read pg_backend_pid()');
  }
  return Number(pid);
}

/**
 * Waits until `pg_locks` confirms another backend is actively blocked by `blockerPid`.
 */
export async function waitForBlockedByPid(
  db: Db,
  blockerPid: number,
  isDone: () => boolean,
  timeoutMs = 4000,
): Promise<ObservedWaiter | null> {
  const deadline = Date.now() + timeoutMs;
  while (!isDone() && Date.now() < deadline) {
    const res = await db.execute<{ pid: number | string }>(sql`
      SELECT pid
      FROM pg_locks
      WHERE NOT granted
        AND ${blockerPid} = ANY(pg_blocking_pids(pid))
      LIMIT 1
    `);
    const pid = extractRows<{ pid: number | string }>(res)[0]?.pid;
    if (pid !== undefined) {
      return { pid: Number(pid), observedAt: Date.now() };
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  return null;
}

/**
 * Row-lock waiter probe without requiring `RBAC_ADMIN` advisory lock.
 */
export async function waitForRowLockWaiter(
  db: Db,
  blockerPid: number,
  isDone: () => boolean,
  timeoutMs = 4000,
): Promise<ObservedWaiter | null> {
  const deadline = Date.now() + timeoutMs;
  while (!isDone() && Date.now() < deadline) {
    const res = await db.execute<{ pid: number | string }>(sql`
      SELECT l.pid
      FROM pg_locks l
      WHERE l.granted = false
        AND l.locktype <> 'advisory'
        AND ${blockerPid} = ANY(pg_blocking_pids(l.pid))
      LIMIT 1
    `);
    const pid = extractRows<{ pid: number | string }>(res)[0]?.pid;
    if (pid !== undefined) {
      return { pid: Number(pid), observedAt: Date.now() };
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  return null;
}

/**
 * Order 1 ("bên thu hồi đi trước"):
 * - Runs `holdAndMutate(tx)` which locks user/session/role and mutates uncommitted state.
 * - Starts `sendRequest()` while the revocation tx is still open.
 * - Confirms via `pg_locks` that the HTTP request is blocked on `blockerPid`.
 * - Commits the revocation tx (always released in `finally`) and returns the HTTP response.
 */
export async function runRevokeFirstRace<TRes>(opts: {
  db: Db;
  holdAndMutate: (tx: Db) => Promise<void>;
  sendRequest: () => PromiseLike<TRes>;
  timeoutMs?: number;
}): Promise<{ res: TRes; waiter: ObservedWaiter }> {
  const timeoutMs = opts.timeoutMs ?? 4000;
  const locked = Promise.withResolvers<number>();
  const releaseRevoker = Promise.withResolvers<void>();

  const revokerTx = opts.db.transaction(async (tx) => {
    const pid = await getBackendPid(tx);
    await opts.holdAndMutate(tx);
    locked.resolve(pid);
    await releaseRevoker.promise;
  });

  let reqDone = false;
  let reqPromise: Promise<TRes> | null = null;

  try {
    const blockerPid = await locked.promise;
    reqPromise = Promise.resolve(opts.sendRequest()).then((res) => {
      reqDone = true;
      return res;
    });

    const waiter = await waitForBlockedByPid(opts.db, blockerPid, () => reqDone, timeoutMs);
    releaseRevoker.resolve();
    await revokerTx;
    const res = await reqPromise;

    if (!waiter) {
      throw new Error(
        'Expected HTTP request to block on verification lock in pg_locks before revoker committed, but no waiter was observed',
      );
    }

    return { res, waiter };
  } finally {
    releaseRevoker.resolve();
    await Promise.allSettled([revokerTx, ...(reqPromise ? [reqPromise] : [])]);
  }
}

/**
 * Order 2 ("bên ghi đi trước"):
 * - Holds a business row/advisory lock in `holdBusinessLock(tx)`.
 * - Starts the writer HTTP request (`sendWrite()`) and proves via `pg_locks` that the writer
 *   is blocked on the business lock (after completing `verifyWriterInTx`).
 * - Starts the revocation HTTP request (`sendRevoke()`) without awaiting it, and proves via
 *   `pg_locks` that the revoker is blocked waiting on the writer's verification lock!
 * - Releases the business lock in `finally`, then returns both responses.
 */
export async function runWriterFirstRace<TWriteRes, TRevokeRes>(opts: {
  db: Db;
  holdBusinessLock: (tx: Db) => Promise<void>;
  sendWrite: () => PromiseLike<TWriteRes>;
  sendRevoke: () => PromiseLike<TRevokeRes>;
  timeoutMs?: number;
}): Promise<{
  writeRes: TWriteRes;
  revokeRes: TRevokeRes;
  writerWaiter: ObservedWaiter;
  revokerWaiter: ObservedWaiter;
}> {
  const timeoutMs = opts.timeoutMs ?? 4000;
  const businessLocked = Promise.withResolvers<number>();
  const releaseBusiness = Promise.withResolvers<void>();

  const blockerTx = opts.db.transaction(async (tx) => {
    const pid = await getBackendPid(tx);
    await opts.holdBusinessLock(tx);
    businessLocked.resolve(pid);
    await releaseBusiness.promise;
  });

  let writeDone = false;
  let revokeDone = false;
  let writePromise: Promise<TWriteRes> | null = null;
  let revokePromise: Promise<TRevokeRes> | null = null;

  try {
    const businessBlockerPid = await businessLocked.promise;

    writePromise = Promise.resolve(opts.sendWrite()).then((res) => {
      writeDone = true;
      return res;
    });

    const writerWaiter = await waitForBlockedByPid(
      opts.db,
      businessBlockerPid,
      () => writeDone,
      timeoutMs,
    );
    if (!writerWaiter) {
      throw new Error(
        'Expected writer request to block on business lock in pg_locks, but no waiter was observed',
      );
    }

    revokePromise = Promise.resolve(opts.sendRevoke()).then((res) => {
      revokeDone = true;
      return res;
    });

    const revokerWaiter = await waitForBlockedByPid(
      opts.db,
      writerWaiter.pid,
      () => revokeDone,
      timeoutMs,
    );

    releaseBusiness.resolve();
    await blockerTx;
    const [writeRes, revokeRes] = await Promise.all([writePromise, revokePromise]);

    if (!revokerWaiter) {
      throw new Error(
        'Expected revocation request to wait on writer verification lock in pg_locks, but revoker completed or timed out without waiting',
      );
    }

    return { writeRes, revokeRes, writerWaiter, revokerWaiter };
  } finally {
    releaseBusiness.resolve();
    await Promise.allSettled([
      blockerTx,
      ...(writePromise ? [writePromise] : []),
      ...(revokePromise ? [revokePromise] : []),
    ]);
  }
}
