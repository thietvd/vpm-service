/**
 * Awaits a query whose parameters are sensitive (sender addresses, a template). Drizzle puts the
 * parameters in the error message, which Vitest would print. Replace the error with a fresh one
 * that carries only the label: no message, no `cause`.
 */
export async function awaitSensitiveDb<TRes>(
  label: string,
  query: PromiseLike<TRes>,
): Promise<TRes> {
  try {
    return await query;
  } catch {
    throw new Error(`${label}: query failed (details withheld)`);
  }
}
