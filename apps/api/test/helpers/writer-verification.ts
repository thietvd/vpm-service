import type { Server } from 'node:http';
import { API_ERROR_CODES, type Permission } from '@vpm/shared';
import { and, asc, eq, gt, sql, type Logger } from 'drizzle-orm';
import request from 'supertest';
import { expect } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { ADVISORY_LOCKS, extractRows, setTransactionLockTimeout } from '../../src/db/pg-utils.js';
import {
  auditLog,
  rolePermissions,
  roles,
  userSessions,
} from '../../src/modules/m1-platform/schema.js';
import { extractSessionCookie } from './test-user.js';

export const HAS_POSTGRES = Boolean(process.env['TEST_DATABASE_URL']);

const ALLOWED_LOGIN_ERROR_CODES: ReadonlySet<string> = new Set<string>(API_ERROR_CODES);

/**
 * Awaits a Supertest request whose response may carry secrets (BIOS password, session token).
 * If the response cannot be parsed, SuperAgent rejects with an error that holds `rawResponse`
 * and `headers`, which Vitest would print. Replace it with a fresh error that carries only
 * the label: no message, no `cause`.
 */
export async function awaitSensitiveRequest<TRes>(
  label: string,
  req: PromiseLike<TRes>,
): Promise<TRes> {
  try {
    return await req;
  } catch {
    throw new Error(`${label}: request failed (response withheld)`);
  }
}

export interface FreshLoginSession {
  cookie: string;
  csrfToken: string;
  sessionId: string;
}

export interface ObservedWaiter {
  pid: number;
  observedAt: number;
}

/** One table locked by `SELECT ... FOR ...`. `ids` are the integer parameters of the query. */
export interface CapturedRowLock {
  table: string;
  strength: 'update' | 'no key update' | 'share' | 'key share';
  ids: number[];
}

export interface CapturedTxTrace {
  queries: string[];
  /** The row locks asked for by `SELECT`, in order. */
  rowLocks: CapturedRowLock[];
  acquiredRbacAdmin: boolean;
  /** The keys of all advisory locks asked for, shared or not, in order. */
  advisoryKeys: (readonly number[])[];
  /** What `db.transaction` was opened with. Only `capturePerTxSql` sets it. */
  config?: unknown;
}

/** Exclusive, shared or only tried. */
const ANY_ADVISORY_LOCK = /pg_(?:try_)?advisory_xact_lock(?:_shared)?\s*\(/i;

function isRbacAdminAdvisoryLock(query: string, params: unknown[]): boolean {
  if (!ANY_ADVISORY_LOCK.test(query)) {
    return false;
  }
  if (params.length >= 2) {
    return (
      Number(params[0]) === ADVISORY_LOCKS.RBAC_ADMIN[0] &&
      Number(params[1]) === ADVISORY_LOCKS.RBAC_ADMIN[1]
    );
  }
  return new RegExp(
    `${ANY_ADVISORY_LOCK.source}\\s*${ADVISORY_LOCKS.RBAC_ADMIN[0]}\\s*,\\s*${ADVISORY_LOCKS.RBAC_ADMIN[1]}\\s*\\)`,
    'i',
  ).test(query);
}

const ROW_LOCK_CLAUSE =
  /\bfor\s+(no\s+key\s+update|update|key\s+share|share)\b(?:\s+of\s+("?\w+"?(?:\s*,\s*"?\w+"?)*))?/gi;
const FROM_CLAUSE =
  /\bfrom\b([\s\S]*?)(?=\b(?:where|group|having|window|union|order|limit|offset|fetch|for)\b|$)/i;
const TABLE_WITH_ALIAS =
  /^\s*(?:only\s+)?(?:"?\w+"?\s*\.\s*)?"?(\w+)"?(?:\s+(?:as\s+)?(?!(?:on|using|natural|inner|cross|left|right|full)\b)"?(\w+)"?)?/i;

/** Reads one statement without subqueries. */
function rowLocksOfFlatSql(flatSql: string, ids: number[]): CapturedRowLock[] {
  const clauses = [...flatSql.matchAll(ROW_LOCK_CLAUSE)];
  if (clauses.length === 0) {
    return [];
  }
  const sources = (FROM_CLAUSE.exec(flatSql)?.[1] ?? '')
    .split(/,|\bjoin\b/i)
    .map((source) => TABLE_WITH_ALIAS.exec(source));
  return clauses.flatMap(([, strength, of]) => {
    const targets = of
      ?.split(',')
      .map((name) => name.replaceAll('"', '').trim())
      .map((name) => sources.find((source) => (source?.[2] ?? source?.[1]) === name));
    return (targets ?? sources).map((source) => {
      const table = source?.[1];
      if (table === undefined) {
        throw new Error('A query locks rows of a table that rowLocksOf does not recognise');
      }
      return {
        table,
        strength: strength!.toLowerCase().replace(/\s+/g, ' ') as CapturedRowLock['strength'],
        ids,
      };
    });
  });
}

/**
 * The row locks that `query` asks for, one per table, subqueries first. A join without `OF` locks
 * every joined table. Throws a fixed message when the table is not recognised.
 */
export function rowLocksOf(query: string, params: unknown[] = []): CapturedRowLock[] {
  const ids = params.filter(
    (param): param is number => typeof param === 'number' && Number.isSafeInteger(param),
  );
  const locks: CapturedRowLock[] = [];
  let rest = query.replace(/'[^']*'/g, "''");
  // Innermost first, so that a subquery does not lend its tables to the statement around it.
  for (let outer = ''; outer !== rest;) {
    outer = rest;
    rest = outer.replace(/\(([^()]*)\)/g, (_match, inner: string) => {
      locks.push(...rowLocksOfFlatSql(inner, ids));
      return ' ? ';
    });
  }
  return [...locks, ...rowLocksOfFlatSql(rest, ids)];
}

/**
 * Awaits a promise with a hard timeout, always clearing the timer in `finally`.
 */
export async function awaitWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Captures SQL queries and whether `RBAC_ADMIN` advisory lock `(1001, 0)` was acquired,
 * grouped per `db.transaction` invocation. Of the query parameters it stores only lock keys and
 * the integer ids of row locks. Rejects when a row lock is on a table it does not recognise.
 */
export async function capturePerTxSql(db: Db, fn: () => Promise<void>): Promise<CapturedTxTrace[]> {
  const traces: CapturedTxTrace[] = [];
  let rowLockError: Error | undefined;
  const origTransaction = db.transaction.bind(db);
  db.transaction = ((cb: (tx: Db) => Promise<unknown>, cfg?: unknown) =>
    origTransaction(async (tx) => {
      const trace: CapturedTxTrace = {
        queries: [],
        rowLocks: [],
        acquiredRbacAdmin: false,
        advisoryKeys: [],
        config: cfg,
      };
      traces.push(trace);
      const session = tx._.session as unknown as { logger: Logger };
      const origLogger = session.logger;
      session.logger = {
        logQuery(query, params) {
          trace.queries.push(query);
          try {
            trace.rowLocks.push(...rowLocksOf(query, params));
          } catch (err) {
            // Thrown here, the application would turn it into a 500. Fail the test below instead.
            rowLockError ??= err as Error;
          }
          if (isRbacAdminAdvisoryLock(query, params)) {
            trace.acquiredRbacAdmin = true;
          }
          if (ANY_ADVISORY_LOCK.test(query)) {
            trace.advisoryKeys.push(params.map(Number));
          }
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
  if (rowLockError !== undefined) {
    throw rowLockError;
  }

  return traces;
}

/**
 * Captures every SQL statement executed inside `db.transaction` during `fn`,
 * plus whether `RBAC_ADMIN (1001, 0)` was acquired. Works on both PGlite and PostgreSQL.
 */
export async function captureTxSql(db: Db, fn: () => Promise<void>): Promise<CapturedTxTrace> {
  const traces = await capturePerTxSql(db, fn);
  return {
    queries: traces.flatMap((t) => t.queries),
    rowLocks: traces.flatMap((t) => t.rowLocks),
    acquiredRbacAdmin: traces.some((t) => t.acquiredRbacAdmin),
    advisoryKeys: traces.flatMap((t) => t.advisoryKeys),
  };
}

/**
 * Asserts that `verifyWriterInTx` executed in strict lock order without acquiring `RBAC_ADMIN`:
 *   lock_timeout -> "user" FOR SHARE -> "user_session" FOR UPDATE -> "role" ORDER BY id ASC FOR SHARE OF "role"
 * Optionally verifies that a subsequent SQL statement (`beforeSql`) ran AFTER role locking.
 */
export function expectWriterVerificationSql(
  trace: CapturedTxTrace,
  opts?: {
    beforeSql?: RegExp;
    expectedCount?: number;
  },
): void {
  expect(trace.acquiredRbacAdmin).toBe(false);

  const capturedSql = trace.queries;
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
 * does not interfere with lock points. Never logs response bodies.
 */
export async function loginFresh(
  db: Db,
  server: Server,
  username: string,
  password: string,
): Promise<FreshLoginSession> {
  const res = await awaitSensitiveRequest(
    `Fresh login for ${username}`,
    request(server).post('/api/v1/auth/login').send({ username, password }),
  );
  if (res.status !== 200) {
    const body = res.body as { code?: unknown } | null;
    const rawCode = typeof body?.code === 'string' ? body.code : '';
    const errCode = ALLOWED_LOGIN_ERROR_CODES.has(rawCode) ? rawCode : 'UNKNOWN';
    throw new Error(`Fresh login failed for ${username}: HTTP ${res.status} (${errCode})`);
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
 * - Propagates any early blocker failure immediately into `locked.reject` (never hangs until Vitest timeout).
 * - Starts `sendRequest()` while the revocation tx is still open.
 * - Confirms via `pg_locks` that the HTTP request is blocked on `blockerPid`.
 * - Commits the revocation tx (always released in `finally` with a fallback timer) and returns the HTTP response.
 */
export async function runRevokeFirstRace<TRes>(opts: {
  db: Db;
  holdAndMutate: (tx: Db) => Promise<void>;
  sendRequest: () => PromiseLike<TRes>;
  timeoutMs?: number;
}): Promise<{ res: TRes; waiter: ObservedWaiter }> {
  const timeoutMs = opts.timeoutMs ?? 4000;
  const fallbackHoldMs = timeoutMs + 3000;
  const locked = Promise.withResolvers<number>();
  const releaseRevoker = Promise.withResolvers<void>();

  const revokerTx = opts.db
    .transaction(async (tx) => {
      let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await setTransactionLockTimeout(tx, timeoutMs);
        const pid = await getBackendPid(tx);
        await opts.holdAndMutate(tx);
        locked.resolve(pid);
        await Promise.race([
          releaseRevoker.promise,
          new Promise<void>((resolve) => {
            fallbackTimer = setTimeout(resolve, fallbackHoldMs);
          }),
        ]);
      } finally {
        if (fallbackTimer !== undefined) {
          clearTimeout(fallbackTimer);
        }
      }
    })
    .catch((err: unknown) => {
      locked.reject(err);
      throw err;
    });
  // Avoid Node unhandledRejection if the caller exits via another path before finally settles.
  revokerTx.catch(() => undefined);

  let reqDone = false;
  let reqPromise: Promise<TRes> | null = null;
  let waiterPromise: Promise<ObservedWaiter | null> | null = null;

  try {
    const blockerPid = await awaitWithTimeout(
      locked.promise,
      timeoutMs,
      'Revoker tx acquiring lock',
    );
    reqPromise = Promise.resolve()
      .then(() => opts.sendRequest())
      .finally(() => {
        reqDone = true;
      });
    reqPromise.catch(() => undefined);

    waiterPromise = waitForBlockedByPid(opts.db, blockerPid, () => reqDone, timeoutMs);
    const waiter = await waiterPromise;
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
    reqDone = true;
    releaseRevoker.resolve();
    await Promise.allSettled([
      revokerTx,
      ...(waiterPromise ? [waiterPromise] : []),
      ...(reqPromise ? [reqPromise] : []),
    ]);
  }
}

/**
 * Order 2 ("bên ghi đi trước"):
 * - Holds a business row/advisory lock in `holdBusinessLock(tx)` (bounded by `SET LOCAL lock_timeout`;
 *   forwards any early/connection errors immediately to `businessLocked.reject`).
 * - Starts the writer HTTP request (`sendWrite()`) and proves via `pg_locks` that the writer
 *   is blocked on the business lock (after completing `verifyWriterInTx`).
 * - Starts the revocation HTTP request (`sendRevoke()`) without awaiting it, and proves via
 *   `pg_locks` that the revoker is blocked waiting on the writer's verification lock.
 * - Releases the business lock in `finally` (with a fallback timer), then returns both responses.
 */
export async function runWriterFirstRace<
  TWriteRes extends { status: number },
  TRevokeRes extends { status: number },
>(opts: {
  db: Db;
  holdBusinessLock: (tx: Db) => Promise<void>;
  sendWrite: () => PromiseLike<TWriteRes>;
  sendRevoke: () => PromiseLike<TRevokeRes>;
  expectedRevokeStatus?: number;
  timeoutMs?: number;
}): Promise<{
  writeRes: TWriteRes;
  revokeRes: TRevokeRes;
  writerWaiter: ObservedWaiter;
  revokerWaiter: ObservedWaiter;
}> {
  const timeoutMs = opts.timeoutMs ?? 4000;
  const fallbackHoldMs = timeoutMs * 2 + 3000;
  const expectedRevokeStatus = opts.expectedRevokeStatus ?? 200;
  const businessLocked = Promise.withResolvers<number>();
  const releaseBusiness = Promise.withResolvers<void>();

  const blockerTx = opts.db
    .transaction(async (tx) => {
      let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await setTransactionLockTimeout(tx, timeoutMs);
        const pid = await getBackendPid(tx);
        await opts.holdBusinessLock(tx);
        businessLocked.resolve(pid);
        await Promise.race([
          releaseBusiness.promise,
          new Promise<void>((resolve) => {
            fallbackTimer = setTimeout(resolve, fallbackHoldMs);
          }),
        ]);
      } finally {
        if (fallbackTimer !== undefined) {
          clearTimeout(fallbackTimer);
        }
      }
    })
    .catch((err: unknown) => {
      businessLocked.reject(err);
      throw err;
    });
  blockerTx.catch(() => undefined);

  let writeDone = false;
  let revokeDone = false;
  let writePromise: Promise<TWriteRes> | null = null;
  let revokePromise: Promise<TRevokeRes> | null = null;
  let writerWaiterPromise: Promise<ObservedWaiter | null> | null = null;
  let revokerWaiterPromise: Promise<ObservedWaiter | null> | null = null;

  try {
    const businessBlockerPid = await awaitWithTimeout(
      businessLocked.promise,
      timeoutMs,
      'Business blocker tx acquiring lock',
    );

    writePromise = Promise.resolve()
      .then(() => opts.sendWrite())
      .finally(() => {
        writeDone = true;
      });
    writePromise.catch(() => undefined);

    writerWaiterPromise = waitForBlockedByPid(
      opts.db,
      businessBlockerPid,
      () => writeDone,
      timeoutMs,
    );
    const writerWaiter = await writerWaiterPromise;
    if (!writerWaiter) {
      releaseBusiness.resolve();
      const earlyWrite = await writePromise;
      throw new Error(
        `Expected writer request to block on business lock in pg_locks, but it did not (HTTP ${earlyWrite.status})`,
      );
    }

    revokePromise = Promise.resolve()
      .then(() => opts.sendRevoke())
      .finally(() => {
        revokeDone = true;
      });
    revokePromise.catch(() => undefined);

    revokerWaiterPromise = waitForBlockedByPid(
      opts.db,
      writerWaiter.pid,
      () => revokeDone,
      timeoutMs,
    );
    const revokerWaiter = await revokerWaiterPromise;

    releaseBusiness.resolve();
    await blockerTx;
    const [writeRes, revokeRes] = await Promise.all([writePromise, revokePromise]);

    if (revokeRes.status !== expectedRevokeStatus) {
      throw new Error(
        `Expected revocation request to return HTTP ${expectedRevokeStatus}, got HTTP ${revokeRes.status}`,
      );
    }

    if (!revokerWaiter) {
      throw new Error(
        `Expected revocation request (HTTP ${revokeRes.status}) to wait on writer verification lock in pg_locks, but no waiter was observed`,
      );
    }

    return { writeRes, revokeRes, writerWaiter, revokerWaiter };
  } finally {
    writeDone = true;
    revokeDone = true;
    releaseBusiness.resolve();
    await Promise.allSettled([
      blockerTx,
      ...(writerWaiterPromise ? [writerWaiterPromise] : []),
      ...(revokerWaiterPromise ? [revokerWaiterPromise] : []),
      ...(writePromise ? [writePromise] : []),
      ...(revokePromise ? [revokePromise] : []),
    ]);
  }
}

/**
 * Holds a row lock while sending a request expected to time out with 429 LOCK_TIMEOUT.
 * - Bounds the holder's own lock acquisition via `SET LOCAL lock_timeout`.
 * - Forwards any early/connection transaction errors immediately to `lockAcquired.reject`.
 * - Measures `holdAfterWaiterMs` starting FROM when the waiter is observed in `pg_locks`,
 *   with a separate fallback timer (`waiterObserveTimeoutMs + 2000ms`) before observation.
 * - Stops `pg_locks` polling immediately if the HTTP request fails early, and always releases
 *   the holder lock and awaits all promises in `finally`.
 */
export async function runLockTimeoutRace<TRes>(opts: {
  db: Db;
  holdLock: (tx: Db) => Promise<void>;
  sendRequest: () => PromiseLike<TRes>;
  holdAfterWaiterMs: number;
  waiterObserveTimeoutMs?: number;
  acquireTimeoutMs?: number;
}): Promise<{
  waiter: ObservedWaiter | null;
  res: TRes;
  responseAt: number;
  blockerReleasedAt: number;
}> {
  const acquireTimeoutMs = opts.acquireTimeoutMs ?? 4000;
  const waiterObserveTimeoutMs = opts.waiterObserveTimeoutMs ?? 5000;
  const preWaiterFallbackMs = waiterObserveTimeoutMs + 2000;
  const lockAcquired = Promise.withResolvers<number>();
  const waiterObserved = Promise.withResolvers<void>();
  const releaseBlocker = Promise.withResolvers<void>();
  let blockerReleasedAt = 0;

  const blockerPromise = opts.db
    .transaction(async (tx) => {
      let preWaiterTimer: ReturnType<typeof setTimeout> | undefined;
      let postWaiterTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await setTransactionLockTimeout(tx, acquireTimeoutMs);
        const pid = await getBackendPid(tx);
        await opts.holdLock(tx);
        lockAcquired.resolve(pid);

        const preOutcome = await Promise.race([
          releaseBlocker.promise.then(() => 'released' as const),
          waiterObserved.promise.then(() => 'observed' as const),
          new Promise<'fallback'>((resolve) => {
            preWaiterTimer = setTimeout(() => resolve('fallback'), preWaiterFallbackMs);
          }),
        ]);

        if (preOutcome === 'observed') {
          await Promise.race([
            releaseBlocker.promise,
            new Promise<void>((resolve) => {
              postWaiterTimer = setTimeout(resolve, opts.holdAfterWaiterMs);
            }),
          ]);
        }

        blockerReleasedAt = Date.now();
      } finally {
        if (preWaiterTimer !== undefined) {
          clearTimeout(preWaiterTimer);
        }
        if (postWaiterTimer !== undefined) {
          clearTimeout(postWaiterTimer);
        }
      }
    })
    .catch((err: unknown) => {
      lockAcquired.reject(err);
      throw err;
    });
  blockerPromise.catch(() => undefined);

  let reqDone = false;
  let waiterPromise: Promise<ObservedWaiter | null> | null = null;
  let reqPromise: Promise<{ res: TRes; responseAt: number }> | null = null;

  try {
    const blockerPid = await awaitWithTimeout(
      lockAcquired.promise,
      acquireTimeoutMs,
      'Lock-timeout blocker acquiring lock',
    );
    waiterPromise = waitForRowLockWaiter(
      opts.db,
      blockerPid,
      () => reqDone,
      waiterObserveTimeoutMs,
    ).then((observed) => {
      if (observed !== null) {
        waiterObserved.resolve();
      }
      return observed;
    });
    reqPromise = Promise.resolve()
      .then(() => opts.sendRequest())
      .then((res) => ({ res, responseAt: Date.now() }))
      .finally(() => {
        reqDone = true;
      });

    const [waiter, { res, responseAt }] = await Promise.all([waiterPromise, reqPromise]);
    // Brief pause before releasing early so blockerReleasedAt > responseAt strictly when 429 fired before holdAfterWaiterMs.
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    releaseBlocker.resolve();
    await blockerPromise;

    return { waiter, res, responseAt, blockerReleasedAt };
  } finally {
    reqDone = true;
    releaseBlocker.resolve();
    await Promise.allSettled([
      ...(waiterPromise ? [waiterPromise] : []),
      ...(reqPromise ? [reqPromise] : []),
      blockerPromise,
    ]);
  }
}
