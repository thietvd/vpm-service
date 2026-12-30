import { sqlStateOf } from '../../src/db/client.js';

/** The text is written in a helper and names no server, account or statement. */
export class HelperError extends Error {}

/** Every error that leaves `run` is one of this file. */
export async function hidingErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw safeErrorOf(err);
  }
}

/** Runs every step, also after one that failed. Then throws the first error, if there is one. */
export async function runEveryStep(...steps: (() => Promise<unknown>)[]): Promise<void> {
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (err) {
      errors.push(err);
    }
  }
  if (errors.length > 0) {
    throw safeErrorOf(errors[0]);
  }
}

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
