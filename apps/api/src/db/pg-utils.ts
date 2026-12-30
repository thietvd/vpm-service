import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError } from '../common/errors.js';
import type { Db } from './client.js';

export const PG_INT_MAX = 2_147_483_647;

export const idParamSchema = z
  .string()
  .regex(/^[1-9]\d*$/, 'id must be a positive integer')
  .transform((val) => Number(val))
  .refine((num) => Number.isSafeInteger(num) && num >= 1 && num <= PG_INT_MAX, {
    message: 'id must be a valid 32-bit positive integer',
  });

export const ADVISORY_LOCKS = {
  RBAC_ADMIN: [1001, 0] as const,
  /**
   * Which station is below which. A transaction that writes within the scope of its caller holds it
   * shared, so that the scope stays true until the commit; a change of the tree holds it alone.
   */
  M1_STATION_TREE: [1002, 0] as const,
  /**
   * Serializes `PUT /settings` before `verifyWriterInTx` so two concurrent admins saving
   * session-limit changes cannot deadlock across `system_setting` and `user_session`.
   */
  M1_SETTINGS_WRITE: [1003, 0] as const,
  M4_CALENDAR_SCOPE_NS: 2001,
  M4_SLA_CONFIG_NS: 2002,
  /** The contacts and branches that an Excel import looks up by name and creates when missing. */
  M2_IMPORT_CUSTOMER_NS: 3001,
  M5_EMAIL_CUSTOMER_NS: 5001,
  /** The senders of all templates. Take it before `M5_EMAIL_CUSTOMER_NS`. */
  M5_EMAIL_TEMPLATE_SENDERS: [5002, 0] as const,
  /**
   * Which mail files have a row. A transaction that writes `eml_path` holds it shared, from its first
   * statement; the deletion of a file without a row holds it alone. Take it before
   * `M5_EMAIL_CUSTOMER_NS`.
   */
  M5_EMAIL_FILES: [5003, 0] as const,
  /** Held by the command `migrate` from its first statement to its last. A lock of the session. */
  MIGRATE_COMMAND: [9001, 0] as const,
} as const;

export const PG_LOCK_NOT_AVAILABLE_CODE = '55P03';

export async function setTransactionLockTimeout(tx: Db, timeoutMs: number): Promise<void> {
  const timeoutValue = `${timeoutMs}ms`;
  await tx.execute(sql`SELECT set_config('lock_timeout', ${timeoutValue}, true)`);
}

export async function setTransactionTimeout(tx: Db, timeoutMs: number): Promise<void> {
  const timeoutValue = `${timeoutMs}ms`;
  await tx.execute(sql`SELECT set_config('transaction_timeout', ${timeoutValue}, true)`);
}

export function isLockTimeoutError(err: unknown): boolean {
  return getPgError(err)?.code === PG_LOCK_NOT_AVAILABLE_CODE;
}

export function toLockTimeoutApiError(): ApiError {
  return new ApiError(429, 'RATE_LIMITED', 'Operation timed out waiting for lock', {
    reason: 'LOCK_TIMEOUT',
  });
}

export async function acquireAdvisoryXactLock(
  tx: Db,
  key: readonly [number, number],
): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${key[0]}, ${key[1]})`);
}

/** Several transactions may hold it at the same time, but not together with an exclusive one. */
export async function acquireSharedAdvisoryXactLock(
  tx: Db,
  key: readonly [number, number],
): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(${key[0]}, ${key[1]})`);
}

const TRY_LOCK_INTERVAL_MS = 25;

/**
 * The exclusive lock, for a rare change behind many shared holders. PostgreSQL makes every later
 * shared request wait behind a waiting exclusive one, so a long import would stop all writes. This
 * one asks again and again and never stands in the queue. 429 `LOCK_TIMEOUT` after `timeoutMs`.
 */
export async function acquireAdvisoryXactLockUnqueued(
  tx: Db,
  key: readonly [number, number],
  timeoutMs: number,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const res = await tx.execute(
      sql`SELECT pg_try_advisory_xact_lock(${key[0]}, ${key[1]}) AS locked`,
    );
    const left = deadline - performance.now();
    // Also for a lock that came too late: the rollback gives it back.
    if (left <= 0) {
      throw toLockTimeoutApiError();
    }
    if (extractRows<{ locked: boolean }>(res)[0]?.locked === true) {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(TRY_LOCK_INTERVAL_MS, left)));
  }
}

export function extractRows<TRow extends Record<string, unknown>>(result: unknown): TRow[] {
  if (result && typeof result === 'object' && 'rows' in result) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) {
      return rows as TRow[];
    }
  }
  return [];
}

export interface PgErrorLike {
  code?: string;
  constraint?: string;
}

export function getPgError(err: unknown): PgErrorLike | null {
  const candidates: unknown[] = [err];
  if (err && typeof err === 'object' && 'cause' in err) {
    candidates.push((err as { cause?: unknown }).cause);
  }
  for (const candidate of candidates) {
    if (candidate && typeof candidate === 'object' && 'code' in candidate) {
      const rec = candidate as { code?: unknown; constraint?: unknown };
      if (typeof rec.code === 'string') {
        return {
          code: rec.code,
          ...(typeof rec.constraint === 'string' ? { constraint: rec.constraint } : {}),
        };
      }
    }
  }
  return null;
}

export function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
