import type { Db } from '../../src/db/client.js';
import { emailMessages, emailTemplates } from '../../src/modules/m5-tickets/email/schema.js';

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

export async function insertEmailTemplateSafe(
  db: Db,
  values: typeof emailTemplates.$inferInsert,
): Promise<{ id: number }> {
  const [row] = await awaitSensitiveDb(
    'insert email_template',
    db.insert(emailTemplates).values(values).returning({ id: emailTemplates.id }),
  );
  if (!row) {
    throw new Error('insert email_template: missing row');
  }
  return row;
}

export async function insertEmailMessageSafe(
  db: Db,
  values: typeof emailMessages.$inferInsert,
): Promise<{ id: number }> {
  const [row] = await awaitSensitiveDb(
    'insert email_message',
    db.insert(emailMessages).values(values).returning({ id: emailMessages.id }),
  );
  if (!row) {
    throw new Error('insert email_message: missing row');
  }
  return row;
}
