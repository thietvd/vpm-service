import 'reflect-metadata';
import { Test, type TestingModule } from '@nestjs/testing';
import { and, asc, count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { tmsTemplateDefinition } from '../../../../packages/shared/test/fixtures/email-template.js';
import { ApiError } from '../../src/common/errors.js';
import type { AuditActor } from '../../src/common/request-context.js';
import { ENV, loadEnv } from '../../src/config/env.js';
import type { DbHandle } from '../../src/db/client.js';
import { DB_HANDLE, DbModule } from '../../src/db/db.module.js';
import { ADVISORY_LOCKS } from '../../src/db/pg-utils.js';
import { CoreModule } from '../../src/modules/m1-platform/core/core.module.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { EmailModule } from '../../src/modules/m5-tickets/email/email.module.js';
import { emailTemplates } from '../../src/modules/m5-tickets/email/schema.js';
import { raceBlockerThenWaiterOnAdvisoryLock } from '../helpers/advisory-race.js';
import { insertTestCustomer } from '../helpers/rbac.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };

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
      definition: tmsTemplateDefinition(['T06@Example.com']),
    });
    expect({ mode: row.mode, version: row.version, name: row.name }).toEqual({
      mode: 'OFF',
      version: 1,
      name: 'Mẫu thử'.normalize('NFC'),
    });
    expect(row.customer_id).toBe(customerId);
    expect(row.condition.sender).toEqual(['t06@example.com']);

    const audits = await auditsOf(row.id);
    expect(audits.map((a) => a.field).sort()).toEqual([
      'code',
      'condition',
      'customer_id',
      'defaults',
      'fields',
      'mode',
      'name',
      'options',
      'version',
    ]);
    expect(audits.every((a) => a.source === 'SYSTEM' && a.user_id === null)).toBe(true);

    expect((await service.findByCode('t06'))?.id).toBe(row.id);
    expect(await service.findByCode('t06-none')).toBeNull();
    expect((await service.getById(row.id))?.code).toBe('t06');
    expect(await service.getById(999_999)).toBeNull();
  });

  it('T01-06: rejects an invalid input and an unknown customer, and writes nothing', async () => {
    const before = await totals();
    const broken = tmsTemplateDefinition(['bad@example.com']);
    broken.fields.terminal_no.regex = '(';
    expect(
      await apiErrorOf(() =>
        service.create(SYSTEM, { customerId, code: 'bad', name: 'Bad', definition: broken }),
      ),
    ).toBe('400 VALIDATION_FAILED');
    expect(await apiErrorOf(() => create('Bad_Code', ['bad@example.com']))).toBe(
      '400 VALIDATION_FAILED',
    );
    expect(
      await apiErrorOf(() =>
        service.create(SYSTEM, {
          customerId,
          code: 'bad',
          name: '  ',
          definition: tmsTemplateDefinition(['bad@example.com']),
        }),
      ),
    ).toBe('400 VALIDATION_FAILED');
    expect(await apiErrorOf(() => create('bad', ['bad@example.com'], 999_999))).toBe(
      '404 NOT_FOUND',
    );
    expect(await totals()).toEqual(before);
  });

  it('T01-07: rejects a sender of another template, whatever the letter case', async () => {
    // Inserted directly with upper case: the check must not rely on the stored case.
    await testDb.db.insert(emailTemplates).values({
      customer_id: otherCustomerId,
      code: 't07-first',
      name: 'Template',
      ...tmsTemplateDefinition(['first@example.com', 'Alerts.T07@Example.com']),
    });
    const before = await totals();
    expect(
      await apiErrorOf(() => create('t07-second', ['new@example.com', 'ALERTS.t07@example.COM'])),
    ).toBe('422 EMAIL_SENDER_TAKEN');
    expect(await totals()).toEqual(before);
  });

  it('T01-08: setMode raises the version once, ignores a repeat and rejects later modes', async () => {
    const { id } = await create('t08', ['t08@example.com']);
    const auditCount = (await auditsOf(id)).length;

    const on = await service.setMode(SYSTEM, id, 'CHAY_THU');
    expect([on.mode, on.version]).toEqual(['CHAY_THU', 2]);
    const written = (await auditsOf(id)).slice(auditCount);
    expect(written.map((a) => a.field).sort()).toEqual(['mode', 'version']);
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
    const { id } = await create('t10', ['support.vhml@tpb.com.vn']);
    expect((await service.findBySender('SUPPORT.VHML@TPB.COM.VN'))?.id).toBe(id);

    const duplicate = {
      customer_id: customerId,
      name: 'Template',
      ...tmsTemplateDefinition(['Shared.T10@example.com']),
    };
    const [low] = await testDb.db
      .insert(emailTemplates)
      .values({ ...duplicate, code: 't10-low' })
      .returning({ id: emailTemplates.id });
    const [high] = await testDb.db
      .insert(emailTemplates)
      .values({ ...duplicate, code: 't10-high' })
      .returning({ id: emailTemplates.id });
    expect(low!.id).toBeLessThan(high!.id);
    // Moves the lower id to the end of the table, so the scan order alone returns the higher one.
    await testDb.db
      .update(emailTemplates)
      .set({ name: 'Moved' })
      .where(eq(emailTemplates.id, low!.id));
    expect((await service.findBySender('shared.t10@example.com'))?.id).toBe(low!.id);

    expect(await service.findBySender('stranger@example.com')).toBeNull();
    expect(await service.findBySender('')).toBeNull();
  });

  it('T01-11: reports the duplicate code before the duplicate sender', async () => {
    await create('t11', ['t11@example.com']);
    const before = await totals();
    expect(await apiErrorOf(() => create('t11', ['t11@example.com']))).toBe('409 CONFLICT code');
    expect(await totals()).toEqual(before);
  });

  it('T01-11: reports a code taken by another customer between the check and the insert', async () => {
    await create('t11-race', ['t11-race@example.com']);
    const before = await totals();
    // Two customers hold different locks, so only the unique constraint sees this duplicate.
    const spy = vi.spyOn(service, 'findByCode').mockResolvedValueOnce(null);
    try {
      expect(
        await apiErrorOf(() => create('t11-race', ['t11-other@example.com'], otherCustomerId)),
      ).toBe('409 CONFLICT code');
      expect(spy).toHaveBeenCalledOnce();
    } finally {
      spy.mockRestore();
    }
    expect(await totals()).toEqual(before);
  });

  // PGlite has one connection and runs the two calls in turn. Only the api-postgres job makes OFF
  // wait for the lock, so only that job fails when setMode does not read the template again.
  it('T01-13: setMode reads the template again after it gets the lock', async () => {
    const { id } = await create('t13', ['t13@example.com']);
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
