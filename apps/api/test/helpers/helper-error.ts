import { sqlStateOf } from '../../src/db/client.js';

/** The text is written in a helper and names no server, account or statement. */
export class HelperError extends Error {}

/**
 * What may leave a helper: Vitest prints every field of an error, and its causes. An error of the
 * driver, of the server or of Drizzle holds the address, the statement or its values. Of those, only
 * the SQLSTATE stays (`UNKNOWN` without one), in the two fields that `sqlStateOf` reads.
 */
export function safeErrorOf(err: unknown): Error {
  if (err instanceof HelperError) {
    return err;
  }
  const own = sqlStateOf(err);
  const code = own === 'UNKNOWN' && err instanceof Error ? sqlStateOf(err.cause) : own;
  return Object.assign(new Error(`A step of the test database failed (code=${code})`), {
    severity: 'ERROR',
    code,
  });
}
