import 'reflect-metadata';
import { TPBANK_TMS_TEMPLATE } from '@vpm/email-parser';
import { isDeepStrictEqual } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  testSender,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { runInitEmailTemplateCli } from '../../src/cli/init-email-template.js';
import { createDb, type DbHandle } from '../../src/db/client.js';
import { emailTemplates } from '../../src/modules/m5-tickets/email/schema.js';
import { insertTestCustomer } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';

const ENV = { NODE_ENV: 'development', PGLITE_DIR: 'unused-pglite-dir' };
const TMS_ADDRESS = TPBANK_TMS_TEMPLATE.condition.sender[0]!;

describe('email-template:init', { timeout: 60_000 }, () => {
  let testDb: TestDb;
  let customerId: number;
  let otherCustomerId: number;
  let handle: DbHandle;
  const migrate = vi.fn(() => Promise.resolve());
  const close = vi.fn(() => Promise.resolve());
  let out: string;
  let err: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    customerId = (await insertTestCustomer(testDb.db, { name: 'CLI Bank' })).id;
    otherCustomerId = (await insertTestCustomer(testDb.db, { name: 'Other Bank' })).id;
  });

  afterAll(() => testDb.close());

  beforeEach(async () => {
    await testDb.db.delete(emailTemplates);
    out = '';
    err = '';
    migrate.mockClear();
    close.mockClear();
    handle = {
      db: testDb.db,
      migrate,
      close,
      pendingMigrations: () => Promise.resolve(0),
      bossOptions: () => {
        throw new Error('bossOptions is not available in CLI test');
      },
      bossSenderOptions: () => {
        throw new Error('bossSenderOptions is not available in CLI test');
      },
    };
  });

  const run = (args: string[], env: NodeJS.ProcessEnv = ENV) =>
    runInitEmailTemplateCli(args, env, {
      stdout: (s) => {
        out += s;
      },
      stderr: (s) => {
        err += s;
      },
      createDbFn: () => Promise.resolve(handle),
    });

  const init = (id: number) => run(['--', '--customer-id', String(id)]);

  const stored = async () =>
    (await testDb.db.select().from(emailTemplates)).map((t) => [t.customer_id, t.code, t.mode]);

  /** Every run must close the database, and must never migrate it. */
  const expectClosedNotMigrated = (runs = 1) => {
    expect(close.mock.calls.length).toBe(runs);
    expect(migrate.mock.calls.length).toBe(0);
  };

  it('T07-12: creates the OFF template once; a second run exits 0 and changes nothing', async () => {
    expect(await init(customerId)).toBe(0);
    const [first] = await testDb.db.select().from(emailTemplates);
    expect(await stored()).toEqual([[customerId, 'tpbank-tms', 'OFF']]);
    expect([first?.name, first?.version]).toEqual(['TPBank TMS', 1]);
    expectSafe(
      isDeepStrictEqual(
        {
          condition: first?.condition,
          fields: first?.fields,
          options: first?.options,
          defaults: first?.defaults,
        },
        TPBANK_TMS_TEMPLATE,
      ),
      'T07-12: the template must be TPBANK_TMS_TEMPLATE',
    );

    expect(await init(customerId)).toBe(0);
    expect(out).toContain('already exists');
    const after = await testDb.db.select().from(emailTemplates);
    expectSafe(isDeepStrictEqual(after, [first]), 'T07-12: the second run must change nothing');
    expect(err === '').toBe(true);
    expectClosedNotMigrated(2);
  });

  it('T07-12: an unknown customer exits 1 and adds nothing', async () => {
    expect(await init(999_999)).toBe(1);
    expect([out, err]).toEqual(['', 'Error: Customer not found\n']);
    expect(await stored()).toEqual([]);
    expectClosedNotMigrated();
  });

  it('T07-12: a sender held by another template exits 1 and adds nothing', async () => {
    await awaitSensitiveDb(
      'insert the first holder',
      testDb.db.insert(emailTemplates).values({
        customer_id: customerId,
        code: 'holder',
        name: 'Holder',
        ...tmsTemplateDefinition([testSender('a'), TMS_ADDRESS]),
      }),
    );
    expect(await init(customerId)).toBe(1);
    expect(out === '').toBe(true);
    expectSafe(
      err === 'Error: A sender already belongs to another email template\n',
      'T07-12: wrong error text',
    );
    expect(await stored()).toEqual([[customerId, 'holder', 'OFF']]);
    expectClosedNotMigrated();
  });

  it('exits 1 when the template belongs to another customer', async () => {
    expect(await init(otherCustomerId)).toBe(0);
    expect(await init(customerId)).toBe(1);
    expect(err).toBe('Error: Email template belongs to another customer\n');
    expect(await stored()).toEqual([[otherCustomerId, 'tpbank-tms', 'OFF']]);
  });

  it('T07-12: pending migrations exit 1, are not run, and nothing is added', async () => {
    handle.pendingMigrations = () => Promise.resolve(1);
    expect(await init(customerId)).toBe(1);
    expect([out, err]).toEqual([
      '',
      'Error: The database has pending migrations. Start the API first.\n',
    ]);
    expect(await stored()).toEqual([]);
    expectClosedNotMigrated();
  });

  it('T07-12: an empty database stays empty', async () => {
    const empty = await createDb({ kind: 'pglite' });
    try {
      const total = await empty.pendingMigrations();
      expect(total).toBeGreaterThan(0);
      handle = { ...empty, close };
      expect(await init(1)).toBe(1);
      expect(err).toContain('pending migrations');
      expect(await empty.pendingMigrations()).toBe(total);
    } finally {
      await empty.close();
    }
  });

  it('a database error prints only the SQLSTATE', async () => {
    await testDb.owner!.db.execute('ALTER TABLE "email_template" RENAME TO "email_template_away"');
    try {
      expect(await init(customerId)).toBe(1);
    } finally {
      await testDb.owner!.db.execute(
        'ALTER TABLE "email_template_away" RENAME TO "email_template"',
      );
    }
    expectSafe(
      err === 'Error: Database error while creating the email template (PG code: 42P01)\n',
      'the error must hold only the SQLSTATE',
    );
  });

  it.each([[[]], [['--customer-id', '0']], [['--customer-id', 'x']], [['--other', '1']]])(
    'invalid arguments exit 1 before the database is opened (%#)',
    async (args) => {
      expect(await run(args)).toBe(1);
      expect(err).toContain('--customer-id');
      expect(close.mock.calls.length).toBe(0);
    },
  );

  it('needs a database that keeps the template', async () => {
    expect(await run(['--customer-id', '1'], { NODE_ENV: 'development' })).toBe(1);
    expect(err).toMatch(/DATABASE_URL.*PGLITE_DIR/);
  });
});
