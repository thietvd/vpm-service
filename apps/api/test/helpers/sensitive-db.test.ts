import { DrizzleQueryError } from 'drizzle-orm/errors';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { testSender } from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { awaitSensitiveDb } from './sensitive-db.js';

describe('awaitSensitiveDb', () => {
  it('returns the result of a query that succeeds', async () => {
    expect(await awaitSensitiveDb('select', Promise.resolve(7))).toBe(7);
  });

  it('replaces a Drizzle error with one that carries only the label', async () => {
    const sender = testSender('leaky');
    const original = new DrizzleQueryError('insert into "t"', [sender], new Error(sender));
    expectSafe(original.message.includes(sender), 'Drizzle must put the parameters in the message');

    const caught: unknown = await awaitSensitiveDb('insert', Promise.reject(original)).catch(
      (err: unknown) => err,
    );
    expectSafe(
      caught instanceof Error && caught.message === 'insert: query failed (details withheld)',
      'The error must carry only the label',
    );
    const everything = inspect(caught, { showHidden: true, depth: null });
    expectSafe(
      !everything.includes(sender) && !everything.includes('insert into'),
      'The error must not carry the original one',
    );
  });
});
