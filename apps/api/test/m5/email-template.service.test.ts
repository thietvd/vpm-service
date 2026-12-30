import 'reflect-metadata';
import { Test, type TestingModule } from '@nestjs/testing';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { inspect, isDeepStrictEqual } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import {
  testSender,
  TMS_SENDER,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { ApiError } from '../../src/common/errors.js';
import type { AuditActor } from '../../src/common/request-context.js';
import { ENV, loadEnv } from '../../src/config/env.js';
import type { Db, DbHandle } from '../../src/db/client.js';
import { DB_HANDLE, DbModule } from '../../src/db/db.module.js';
import {
  acquireAdvisoryXactLock,
  ADVISORY_LOCKS,
  isLockTimeoutError,
} from '../../src/db/pg-utils.js';
import { CoreModule } from '../../src/modules/m1-platform/core/core.module.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import {
  EmailTemplateService,
  EmailTemplateStoreError,
} from '../../src/modules/m5-tickets/email/email-template.service.js';
import { EmailModule } from '../../src/modules/m5-tickets/email/email.module.js';
import { emailTemplates } from '../../src/modules/m5-tickets/email/schema.js';
import {
  captureAdvisoryLocks,
  raceBlockerThenWaiterOnAdvisoryLock,
} from '../helpers/advisory-race.js';
import { insertTestCustomer } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import {
  captureTxSql,
  getBackendPid,
  HAS_POSTGRES,
  waitForBlockedByPid,
} from '../helpers/writer-verification.js';

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };

/** The audit rows of one `create`, sorted. */
const CREATE_AUDIT_FIELDS = [
  'code',
  'condition',
  'customer_id',
  'defaults',
  'fields',
  'mode',
  'name',
  'options',
  'version',
];

/** Status, code and `details.field` only, so a failing test never prints template data. */
async function apiErrorOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'no error';
  } catch (err) {
    if (!(err instanceof ApiError)) {
      return 'not an ApiError';
    }
    const field = err.details?.['field'];
    return [err.status, err.code, ...(typeof field === 'string' ? [field] : [])].join(' ');
  }
}

const STORE_ERROR_PROPS = new Set(['stack', 'message', 'name', 'code', 'constraint']);
const LEAK = /@example\.com|html_table|failed query|insert into|update "|select |forced failure/i;

/** SQLSTATE and constraint of a safe store error, or a fixed label for what is wrong with it. */
async function storeErrorOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'no error';
  } catch (err) {
    if (!(err instanceof EmailTemplateStoreError)) {
      return 'not an EmailTemplateStoreError';
    }
    if (err.message !== 'EMAIL_TEMPLATE_STORE_FAILED') {
      return 'not the fixed message';
    }
    if (!Object.getOwnPropertyNames(err).every((name) => STORE_ERROR_PROPS.has(name))) {
      return 'has an extra property';
    }
    if (LEAK.test(inspect(err, { showHidden: true, depth: null }))) {
      return 'leaks the original error';
    }
    const isTimeout = isLockTimeoutError(err) ? 'lock timeout' : undefined;
    return [err.code, err.constraint, isTimeout].filter((part) => part !== undefined).join(' ');
  }
}

describe('EmailTemplateService', { timeout: 60_000 }, () => {
  let testDb: TestDb;
  let moduleRef: TestingModule;
  let service: EmailTemplateService;
  let customerId: number;
  let otherCustomerId: number;

  beforeAll(async () => {
    testDb = await createTestDb();
    const handle: DbHandle = {
      db: testDb.db,
      migrate: async () => {},
      close: async () => {},
      pendingMigrations: () => Promise.resolve(0),
      bossOptions: () => {
        throw new Error('bossOptions is not available on fakeHandle');
      },
      bossSenderOptions: () => {
        throw new Error('bossSenderOptions is not available on fakeHandle');
      },
    };
    moduleRef = await Test.createTestingModule({ imports: [DbModule, CoreModule, EmailModule] })
      .overrideProvider(ENV)
      .useValue(loadEnv({ NODE_ENV: 'test' }))
      .overrideProvider(DB_HANDLE)
      .useValue(handle)
      .compile();
    service = moduleRef.get(EmailTemplateService);
    customerId = (await insertTestCustomer(testDb.db, { name: 'Template Bank' })).id;
    otherCustomerId = (await insertTestCustomer(testDb.db, { name: 'Other Bank' })).id;
  });

  afterAll(async () => {
    await moduleRef.close();
    await testDb.close();
  });

  const create = (code: string, sender: string[], customer = customerId) =>
    service.create(SYSTEM, {
      customerId: customer,
      code,
      name: 'Template',
      definition: tmsTemplateDefinition(sender),
    });

  const totals = async () => {
    const [templates] = await testDb.db.select({ n: count() }).from(emailTemplates);
    const [audits] = await testDb.db
      .select({ n: count() })
      .from(auditLog)
      .where(eq(auditLog.entity, 'email_template'));
    return { templates: templates?.n, audits: audits?.n };
  };

  const auditsOf = (id: number) =>
    testDb.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'email_template'), eq(auditLog.entity_id, String(id))))
      .orderBy(asc(auditLog.id));

  /** Changes the schema so that a real statement of the service fails, then puts it back. */
  const withDdl = async <T>(up: string, down: string, run: () => Promise<T>): Promise<T> => {
    await testDb.owner!.db.execute(sql.raw(up));
    try {
      return await run();
    } finally {
      await testDb.owner!.db.execute(sql.raw(down));
    }
  };

  /** Fails with the SQLSTATE of a lock timeout. */
  const withForcedFailure = async <T>(
    event: 'INSERT' | 'UPDATE',
    table: string,
    run: () => Promise<T>,
  ): Promise<T> => {
    await testDb.owner!.db.execute(sql`
      CREATE OR REPLACE FUNCTION force_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'forced failure' USING ERRCODE = '55P03'; END $$
    `);
    return withDdl(
      `CREATE TRIGGER "force_failure" BEFORE ${event} ON "${table}"
         FOR EACH ROW EXECUTE FUNCTION force_failure()`,
      `DROP TRIGGER "force_failure" ON "${table}"`,
      run,
    );
  };

  /** The rows must be exactly one for each of `wanted`, which is sorted. */
  const expectFields = (rows: Awaited<ReturnType<typeof auditsOf>>, wanted: string[]) =>
    expectSafe(
      isDeepStrictEqual(rows.map((row) => row.field).sort(), wanted),
      'the audited fields are different',
    );

  /** Old and new values of one field, in write order, compared without printing them. */
  const hasChanges = (
    rows: Awaited<ReturnType<typeof auditsOf>>,
    field: string,
    wanted: [string, string][],
  ) =>
    JSON.stringify(rows.filter((a) => a.field === field).map((a) => [a.old_value, a.new_value])) ===
    JSON.stringify(wanted);

  it('T01-06: creates a template in OFF mode, version 1, and audits it as SYSTEM', async () => {
    const row = await service.create(SYSTEM, {
      customerId,
      code: 't06',
      name: '  Mẫu thử '.normalize('NFD'),
      definition: tmsTemplateDefinition([testSender('t06').toUpperCase()]),
    });
    expect([row.mode, row.version]).toEqual(['OFF', 1]);
    expectSafe(row.name === 'Mẫu thử'.normalize('NFC'), 'The name must be trimmed and in NFC');
    expect(row.customer_id).toBe(customerId);
    expectSafe(
      isDeepStrictEqual(row.condition.sender, [testSender('t06')]),
      'The sender must be stored in lower case',
    );

    const audits = await auditsOf(row.id);
    expectFields(audits, CREATE_AUDIT_FIELDS);
    expect(audits.every((a) => a.source === 'SYSTEM' && a.user_id === null)).toBe(true);

    expect((await service.findByCode('t06'))?.id).toBe(row.id);
    expectSafe((await service.findByCode('t06-none')) === null, 'An unknown code must give null');
    expect((await service.getById(row.id))?.code).toBe('t06');
    expectSafe((await service.getById(999_999)) === null, 'An unknown id must give null');
  });

  it('T01-06: rejects an invalid input and an unknown customer, and writes nothing', async () => {
    const before = await totals();
    const broken = tmsTemplateDefinition([testSender('bad')]);
    broken.fields.terminal_no.regex = '(';
    expect(
      await apiErrorOf(() =>
        service.create(SYSTEM, { customerId, code: 'bad', name: 'Bad', definition: broken }),
      ),
    ).toBe('400 VALIDATION_FAILED');
    expect(await apiErrorOf(() => create('Bad_Code', [testSender('bad')]))).toBe(
      '400 VALIDATION_FAILED',
    );
    expect(
      await apiErrorOf(() =>
        service.create(SYSTEM, {
          customerId,
          code: 'bad',
          name: '  ',
          definition: tmsTemplateDefinition([testSender('bad')]),
        }),
      ),
    ).toBe('400 VALIDATION_FAILED');
    expect(await apiErrorOf(() => create('bad', [testSender('bad')], 999_999))).toBe(
      '404 NOT_FOUND',
    );
    expect(await totals()).toEqual(before);
  });

  it('T01-07: rejects a sender of another template, whatever the letter case', async () => {
    // Inserted directly with upper case: the check must not rely on the stored case.
    await awaitSensitiveDb(
      'insert the first template',
      testDb.db.insert(emailTemplates).values({
        customer_id: otherCustomerId,
        code: 't07-first',
        name: 'Template',
        ...tmsTemplateDefinition([testSender('first'), testSender('alerts.t07').toUpperCase()]),
      }),
    );
    const before = await totals();
    expect(
      await apiErrorOf(() => create('t07-second', [testSender('new'), testSender('Alerts.T07')])),
    ).toBe('422 EMAIL_SENDER_TAKEN');
    expect(await totals()).toEqual(before);
  });

  it('T01-08: setMode raises the version once, ignores a repeat and rejects later modes', async () => {
    const { id } = await create('t08', [testSender('t08')]);
    const auditCount = (await auditsOf(id)).length;

    const on = await service.setMode(SYSTEM, id, 'CHAY_THU');
    expect([on.mode, on.version]).toEqual(['CHAY_THU', 2]);
    const written = (await auditsOf(id)).slice(auditCount);
    expectFields(written, ['mode', 'version']);
    expectSafe(
      hasChanges(written, 'mode', [['OFF', 'CHAY_THU']]) &&
        hasChanges(written, 'version', [['1', '2']]),
      'setMode must audit the mode and version change',
    );

    const before = await totals();
    const repeat = await service.setMode(SYSTEM, id, 'CHAY_THU');
    expect([repeat.mode, repeat.version]).toEqual(['CHAY_THU', 2]);
    for (const mode of ['HO_TRO', 'TU_DONG'] as const) {
      expect(await apiErrorOf(() => service.setMode(SYSTEM, id, mode))).toBe(
        '422 EMAIL_MODE_NOT_AVAILABLE',
      );
    }
    const kept = await service.getById(id);
    expect([kept?.mode, kept?.version]).toEqual(['CHAY_THU', 2]);
    expect(kept?.updated_at.getTime()).toBe(on.updated_at.getTime());
    expect(await totals()).toEqual(before);

    expect(await apiErrorOf(() => service.setMode(SYSTEM, 999_999, 'OFF'))).toBe('404 NOT_FOUND');
  });

  it('T01-10: findBySender ignores letter case, returns the lowest id, or null', async () => {
    const { id } = await create('t10', [TMS_SENDER]);
    const found = await service.findBySender(TMS_SENDER.toUpperCase());
    expect(found?.id).toBe(id);

    const duplicate = {
      customer_id: customerId,
      name: 'Template',
      ...tmsTemplateDefinition([testSender('Shared.T10')]),
    };
    const [low] = await awaitSensitiveDb(
      'insert the low id',
      testDb.db
        .insert(emailTemplates)
        .values({ ...duplicate, code: 't10-low' })
        .returning({ id: emailTemplates.id }),
    );
    const [high] = await awaitSensitiveDb(
      'insert the high id',
      testDb.db
        .insert(emailTemplates)
        .values({ ...duplicate, code: 't10-high' })
        .returning({ id: emailTemplates.id }),
    );
    expect(low!.id).toBeLessThan(high!.id);
    // Moves the lower id to the end of the table, so the scan order alone returns the higher one.
    await testDb.db
      .update(emailTemplates)
      .set({ name: 'Moved' })
      .where(eq(emailTemplates.id, low!.id));
    const lowest = await service.findBySender(testSender('shared.t10'));
    expect(lowest?.id).toBe(low!.id);

    // PostgreSQL may still scan the lower id first, so check the query itself too.
    const { queries } = await captureTxSql(testDb.db, async () => {
      await testDb.db.transaction((tx) => service.findBySender(testSender('shared.t10'), tx));
    });
    expectSafe(
      queries.some((q) => /order by "email_template"\."id" asc limit/i.test(q)),
      'findBySender must sort by id before the limit',
    );

    const stranger = await service.findBySender(testSender('stranger'));
    expectSafe(stranger === null, 'An unknown sender must give null');
    expectSafe((await service.findBySender('')) === null, 'An empty sender must give null');
  });

  it('T01-11: reports the duplicate code before the duplicate sender', async () => {
    await create('t11', [testSender('t11')]);
    const before = await totals();
    expect(await apiErrorOf(() => create('t11', [testSender('t11')]))).toBe('409 CONFLICT code');
    expect(await totals()).toEqual(before);
  });

  it('T01-11: reports a code taken by another customer between the check and the insert', async () => {
    await create('t11-race', [testSender('t11-race')]);
    const before = await totals();
    // `create` holds a lock, so only a writer without it can do this. The unique constraint sees it.
    const spy = vi.spyOn(service, 'findByCode').mockResolvedValueOnce(null);
    try {
      expect(
        await apiErrorOf(() => create('t11-race', [testSender('t11-other')], otherCustomerId)),
      ).toBe('409 CONFLICT code');
      expect(spy.mock.calls.length).toBe(1);
    } finally {
      spy.mockRestore();
    }
    expect(await totals()).toEqual(before);
  });

  it('T01-11: reports an unknown customer before the duplicate code and sender', async () => {
    await create('t11-order', [testSender('t11-order')]);
    const before = await totals();
    expect(await apiErrorOf(() => create('t11-order', [testSender('t11-order')], 999_999))).toBe(
      '404 NOT_FOUND',
    );
    expect(await totals()).toEqual(before);
  });

  // The two customers have different customer locks, so the second call must wait for the lock of the
  // senders. On PGlite the two calls run in turn; the api-postgres job proves that the second waits.
  it.each([
    ['code and sender', 't11-both', 't11-both', '409 CONFLICT code'],
    ['sender only', 't11-sender-a', 't11-sender-b', '422 EMAIL_SENDER_TAKEN'],
  ])(
    'T01-11: another customer takes the %s at the same time',
    async (_name, code, otherCode, expected) => {
      const sender = [testSender(code)];
      const before = await totals();
      const { blockerResult, waiterResult } = await raceBlockerThenWaiterOnAdvisoryLock(
        { db: testDb.db, lockKey: ADVISORY_LOCKS.M5_EMAIL_TEMPLATE_SENDERS },
        () => create(otherCode, sender),
        () => apiErrorOf(() => create(code, sender, otherCustomerId)),
      );
      expect(blockerResult.code).toBe(otherCode);
      expect(waiterResult).toBe(expected);
      // All the new audit rows belong to the one template, so the call that lost has written none.
      const audits = await auditsOf(blockerResult.id);
      expectFields(audits, CREATE_AUDIT_FIELDS);
      expectSafe(
        audits.every((a) => a.old_value === null),
        'A new template has no old values',
      );
      expect(await totals()).toEqual({
        templates: before.templates! + 1,
        audits: before.audits! + CREATE_AUDIT_FIELDS.length,
      });
    },
  );

  // On PGlite the only connection belongs to the holder, so `create` could not even start.
  it.skipIf(!HAS_POSTGRES)(
    'N2: create waits for a transaction that holds only the lock of the customer',
    async () => {
      const held = createDeferred<number>();
      const release = createDeferred<void>();
      const holder = testDb.db.transaction(async (tx) => {
        const pid = await getBackendPid(tx);
        await acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId]);
        held.resolve(pid);
        await release.promise;
      });
      let isCreated = false;
      let creating: Promise<string> | undefined;
      try {
        const holderPid = await held.promise;
        creating = apiErrorOf(() => create('n2', [testSender('n2')])).then((outcome) => {
          isCreated = true;
          return outcome;
        });
        const waiter = await waitForBlockedByPid(testDb.db, holderPid, () => isCreated);
        expectSafe(waiter !== null && !isCreated, 'create must wait for the lock of the customer');
      } finally {
        release.resolve(undefined);
        await holder;
        await creating;
      }
      expect(await creating).toBe('no error');
    },
  );

  it('#235: create takes the lock of the senders before the lock of the customer', async () => {
    const locks = await captureAdvisoryLocks(() =>
      create('lock-order', [testSender('lock-order')]),
    );
    expect(locks).toEqual([
      [5002, 0],
      [5001, customerId],
    ]);
  });

  it('T01-11: does not report another unique constraint as a duplicate code', async () => {
    await create('t11-index-a', [testSender('t11-index-a')]);
    const before = await totals();
    const result = await withDdl(
      `CREATE UNIQUE INDEX "forced_idx" ON "email_template" ("customer_id")
         WHERE "code" LIKE 't11-index-%'`,
      'DROP INDEX "forced_idx"',
      () => storeErrorOf(() => create('t11-index-b', [testSender('t11-index-b')])),
    );
    expect(result).toBe('23505 forced_idx');
    expect(await totals()).toEqual(before);
  });

  // On PGlite the two calls run in turn. The api-postgres job proves that the second one waits.
  it('K4: two create calls of one customer wait for each other, so one sender gives one template', async () => {
    const sender = [testSender('k4')];
    const before = await totals();
    const { blockerResult, waiterResult } = await raceBlockerThenWaiterOnAdvisoryLock(
      { db: testDb.db, lockKey: ADVISORY_LOCKS.M5_EMAIL_TEMPLATE_SENDERS },
      () => create('k4-first', sender),
      () => apiErrorOf(() => create('k4-second', sender)),
    );
    expect(blockerResult.code).toBe('k4-first');
    expect(waiterResult).toBe('422 EMAIL_SENDER_TAKEN');
    expect((await totals()).templates).toBe(before.templates! + 1);
  });

  it.each([
    ['text', 'broken'],
    ['object', { a: 1 }],
    ['null', null],
  ])(
    '#207: a stored sender that is %s, not a list, matches nothing and blocks nobody',
    async (kind, stored) => {
      const { condition, ...rest } = tmsTemplateDefinition([]);
      const [broken] = await awaitSensitiveDb(
        'insert the broken template',
        testDb.db
          .insert(emailTemplates)
          .values({
            customer_id: customerId,
            code: `broken-${kind}`,
            name: 'Template',
            ...rest,
            condition: { ...condition, sender: stored as unknown as string[] },
          })
          .returning({ id: emailTemplates.id }),
      );
      try {
        expectSafe(
          (await service.findBySender('broken')) === null,
          'The broken row must not match',
        );
        const { id } = await create(`beside-${kind}`, [testSender(`beside-${kind}`)]);
        expect((await service.findBySender(testSender(`beside-${kind}`)))?.id).toBe(id);
      } finally {
        await testDb.db.delete(emailTemplates).where(eq(emailTemplates.id, broken!.id));
      }
    },
  );

  describe('database errors leave the service without SQL, parameters or cause', () => {
    it('create: the sender query fails', async () => {
      const before = await totals();
      // The code check reads the same table first, so it is told that it saw nothing.
      const spy = vi.spyOn(service, 'findByCode').mockResolvedValueOnce(null);
      try {
        const result = await withDdl(
          'ALTER TABLE "email_template" RENAME TO "email_template_away"',
          'ALTER TABLE "email_template_away" RENAME TO "email_template"',
          () => storeErrorOf(() => create('store-a', [testSender('store-a')])),
        );
        expect(result).toBe('42P01');
        expect(spy.mock.calls.length).toBe(1);
      } finally {
        spy.mockRestore();
      }
      expect(await totals()).toEqual(before);
    });

    it.each(['email_template', 'audit_log'])(
      'create: the insert into %s fails and nothing stays',
      async (table) => {
        const before = await totals();
        const result = await withForcedFailure('INSERT', table, () =>
          storeErrorOf(() => create('store-b', [testSender('store-b')])),
        );
        expect(result).toBe('55P03 lock timeout');
        expect(await totals()).toEqual(before);
      },
    );

    it.each([
      ['UPDATE', 'email_template'],
      ['INSERT', 'audit_log'],
    ] as const)('setMode: the %s on %s fails and nothing changes', async (event, table) => {
      const { id } = await create(`store-${event.toLowerCase()}`, [testSender(`store-${event}`)]);
      const before = await totals();
      const result = await withForcedFailure(event, table, () =>
        storeErrorOf(() => service.setMode(SYSTEM, id, 'CHAY_THU')),
      );
      expect(result).toBe('55P03 lock timeout');
      const kept = await service.getById(id);
      expect([kept?.mode, kept?.version]).toEqual(['OFF', 1]);
      expect(await totals()).toEqual(before);
    });

    it('the code of an error that is not from PostgreSQL is dropped', async () => {
      const original = Object.assign(new Error('failed query'), { code: 'ABCDE' });
      const tx = {
        select: () => {
          throw original;
        },
      } as unknown as Db;
      expect(await storeErrorOf(() => service.getById(1, tx))).toBe('');
    });

    it('the read methods fail, with and without a transaction of the caller', async () => {
      const reads: ((tx?: Db) => Promise<unknown>)[] = [
        (tx) => service.findBySender(testSender('store-c'), tx),
        (tx) => service.findByCode('store-c', tx),
        (tx) => service.getById(1, tx),
      ];
      const results = await withDdl(
        'ALTER TABLE "email_template" RENAME TO "email_template_away"',
        'ALTER TABLE "email_template_away" RENAME TO "email_template"',
        async () => {
          const seen: string[] = [];
          for (const read of reads) {
            seen.push(await storeErrorOf(() => read()));
            seen.push(await storeErrorOf(() => testDb.db.transaction((tx) => read(tx))));
          }
          seen.push(await storeErrorOf(() => service.setMode(SYSTEM, 1, 'OFF')));
          return seen;
        },
      );
      expect(results).toEqual(Array.from({ length: 7 }, () => '42P01'));
    });
  });

  // PGlite has one connection and runs the two calls in turn. Only the api-postgres job makes OFF
  // wait for the lock, so only that job fails when setMode does not read the template again.
  it('T01-13: setMode reads the template again after it gets the lock', async () => {
    const { id } = await create('t13', [testSender('t13')]);
    const auditCount = (await auditsOf(id)).length;
    const { blockerResult, waiterResult } = await raceBlockerThenWaiterOnAdvisoryLock(
      { db: testDb.db, lockKey: [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId] },
      () => service.setMode(SYSTEM, id, 'CHAY_THU'),
      () => service.setMode(SYSTEM, id, 'OFF'),
    );
    expect([blockerResult.mode, blockerResult.version]).toEqual(['CHAY_THU', 2]);
    expect([waiterResult.mode, waiterResult.version]).toEqual(['OFF', 3]);
    const stored = await service.getById(id);
    expect([stored?.mode, stored?.version]).toEqual(['OFF', 3]);

    const written = (await auditsOf(id)).slice(auditCount);
    expectSafe(
      hasChanges(written, 'version', [
        ['1', '2'],
        ['2', '3'],
      ]),
      'The version changes must follow each other',
    );
    expectSafe(
      hasChanges(written, 'mode', [
        ['OFF', 'CHAY_THU'],
        ['CHAY_THU', 'OFF'],
      ]),
      'The mode changes must follow each other',
    );
  });
});
