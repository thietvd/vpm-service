import { isDeepStrictEqual } from 'node:util';
import type { TestingModule } from '@nestjs/testing';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { tmsTemplateDefinition } from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import type { AuditActor } from '../../src/common/request-context.js';
import { ENV, type Env } from '../../src/config/env.js';
import type { Db } from '../../src/db/client.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { splitHeaderBlock } from '../../src/modules/m5-tickets/email/file-mail-source.js';
import type { SourceMail } from '../../src/modules/m5-tickets/email/mail-source.js';
import { emailMessages, emailReviews } from '../../src/modules/m5-tickets/email/schema.js';
import { TYPED } from '../helpers/email-fixtures.js';
import {
  createEmailModule,
  MemoryEmlStore,
  MemoryQueue,
  tmsMailOf,
} from '../helpers/email-pipeline.js';
import {
  answers,
  expectedHash,
  REVIEW_NOTE,
  reviewMailValues,
} from '../helpers/email-review-mails.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { sendJson } from '../helpers/record-version.js';
import { awaitSensitiveDb, insertEmailMessageSafe } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { getAuditRowsAfter, getMaxAuditId } from '../helpers/writer-verification.js';

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };

describe('What a mail and its log hold in the database (#376)', { timeout: 30_000 }, () => {
  const store = new MemoryEmlStore();
  let testApp: TestApp;
  let db: Db;
  let mailModule: TestingModule;
  let coord: LoggedInTestUser;
  let customerId: number;
  let stationId: number;
  let deviceId: number;

  beforeAll(async () => {
    testApp = await createTestApp({ emlStore: store });
    db = testApp.db;
    const queue = new MemoryQueue(db);
    mailModule = await createEmailModule(
      db,
      testApp.app.get<Env>(ENV),
      { store: () => store, queue: () => queue },
      testApp.owner,
    );
    customerId = (await insertTestCustomer(db, { name: 'Storage Bank' })).id;
    stationId = (await insertTestStation(db, { name: 'Storage Station' })).id;
    const [device] = await db
      .insert(equipment)
      .values({
        serial_no: 'STORAGE-1',
        equipment_type: 'CRS',
        customer_id: customerId,
        station_id: stationId,
      })
      .returning({ id: equipment.id });
    deviceId = device!.id;
    coord = await createAndLoginUser(db, testApp.app.getHttpServer(), {
      username: 'storage.coord',
      roleCodes: ['COORD'],
      all_stations: true,
    });
    const templates = mailModule.get(EmailTemplateService);
    const { id } = await awaitSensitiveDb(
      'create a template',
      templates.create(SYSTEM, {
        customerId,
        code: 'storage',
        name: 'Template',
        definition: tmsTemplateDefinition(),
      }),
    );
    await templates.setMode(SYSTEM, id, 'CHAY_THU');
  }, 30_000);

  afterAll(async () => {
    await mailModule.close();
    await testApp.close();
  });

  beforeEach(async () => {
    await db.delete(emailReviews);
    await db.delete(emailMessages);
  });

  const call = (method: 'post' | 'put', path: string, body?: Record<string, unknown>) =>
    sendJson(testApp.app.getHttpServer(), coord, method, `/emails/${path}`, body);

  const ingest = async (mail: SourceMail): Promise<number> => {
    const { outcome, emailId } = await awaitSensitiveDb(
      'ingest a mail',
      mailModule.get(EmailIngestService).ingest(mail),
    );
    expect(outcome).toBe('DA_LUU');
    return emailId;
  };
  const processMail = (id: number) =>
    awaitSensitiveDb(
      'process a mail',
      testApp.app.get(EmailProcessService, { strict: false }).process(id),
    );
  /** Two mails that wait for a person, in two incidents: their devices are not known. */
  const addTwoWaiting = async (): Promise<[number, number]> => {
    const ids: number[] = [];
    for (const inc of ['000000000041', '000000000042']) {
      const id = await ingest(tmsMailOf(`gm-storage-${inc}`, { inc }));
      await processMail(id);
      ids.push(id);
    }
    return [ids[0]!, ids[1]!];
  };
  const rowOf = async (id: number) => {
    const [row] = await db.select().from(emailMessages).where(eq(emailMessages.id, id));
    return row!;
  };

  /**
   * The whole log after `afterId` holds exactly these fields of one record, each `***` on both sides.
   * `entity.field` may be printed; a value may not, because it is private when it is not masked.
   */
  const expectMaskedOnBothSides = async (
    afterId: number,
    entity: string,
    id: number,
    fields: string[],
  ) => {
    const rows = await getAuditRowsAfter(db, afterId);
    expect(rows.map((row) => `${row.entity}.${row.field}`)).toEqual(
      fields.map((field) => `${entity}.${field}`),
    );
    expect(
      rows.map(({ entity_id, user_id, source }) => ({ entity_id, user_id, source })),
      'who changed which record',
    ).toEqual(fields.map(() => ({ entity_id: String(id), user_id: coord.id, source: 'WEB' })));
    expectSafe(
      rows.every((row) => row.old_value === '***'),
      'the old value in the log must be ***',
    );
    expectSafe(
      rows.every((row) => row.new_value === '***'),
      'the new value in the log must be ***',
    );
  };

  it('T376-74 the results of spf, dkim and dmarc are stored each in its own place', async () => {
    const withResults = async (name: string, results: string): Promise<SourceMail> => {
      const mail = tmsMailOf(`gm-auth-${name}`);
      const text = (await mail.fetchRaw()).toString('utf8');
      const raw = Buffer.from(text.replace('spf=pass; dkim=pass; dmarc=pass', results), 'utf8');
      expectSafe(raw.includes(results), 'the mail must hold the results of the test');
      return { ...mail, headerBlock: splitHeaderBlock(raw), fetchRaw: () => Promise.resolve(raw) };
    };
    const first = await ingest(
      await withResults('first', 'spf=softfail; dkim=neutral; dmarc=fail'),
    );
    const second = await ingest(
      await withResults('second', 'dmarc=quarantine; dkim=permerror; spf=none'),
    );
    const wanted = [
      { spf: 'softfail', dkim: 'neutral', dmarc: 'fail' },
      { spf: 'none', dkim: 'permerror', dmarc: 'quarantine' },
    ];
    const stored = async () => [
      (await rowOf(first)).auth_result,
      (await rowOf(second)).auth_result,
    ];

    expect(await stored(), 'after the mail was stored').toEqual(wanted);
    // `process` writes the column again, so it must have a wrong value first.
    await db
      .update(emailMessages)
      .set({ auth_result: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } });
    await processMail(first);
    await processMail(second);
    expect(await stored(), 'after the mail was processed').toEqual(wanted);
  });

  it('T376-75 processing a mail again through the API adds no row', async () => {
    const [id, otherId] = await addTwoWaiting();
    const idsNow = async () =>
      (await db.select({ id: emailMessages.id }).from(emailMessages)).map((row) => row.id);
    expectExactIdSet(await idsNow(), [id, otherId], 'T376-75 the mails before');
    const before = await rowOf(id);
    const other = await rowOf(otherId);

    for (const run of ['first', 'second']) {
      expect((await call('post', `${id}/reprocess`)).status).toBe(200);
      expectExactIdSet(await idsNow(), [id, otherId], `T376-75 the mails after the ${run} run`);
    }
    const after = await rowOf(id);
    expect(after.processed_at!.getTime()).toBeGreaterThan(before.processed_at!.getTime());
    const { processed_at, updated_at } = after;
    expectSafe(
      isDeepStrictEqual(after, { ...before, processed_at, updated_at }),
      'the same file must give the same result',
    );
    expectSafe(isDeepStrictEqual(await rowOf(otherId), other), 'the other mail must not change');
  });

  it('T376-77 the log hides the old and the new description of a mail', async () => {
    const [id, otherId] = await addTwoWaiting();
    const put = (mailId: number, version: number, fault_description: string) =>
      call('put', `${mailId}/manual`, {
        base_version: version,
        equipment_id: null,
        ...TYPED,
        tower: 'LEFT',
        fault_description,
      });
    expect((await put(otherId, 1, 'Description of the other mail')).status).toBe(200);
    expect((await put(id, 1, 'First description')).status).toBe(200);
    const other = await rowOf(otherId);
    const afterId = await getMaxAuditId(db);

    expect((await put(id, 2, 'Second description')).status).toBe(200);
    await expectMaskedOnBothSides(afterId, 'email_message', id, ['fault_description']);
    expectSafe(
      (await rowOf(id)).manual_edit?.fault_description === 'Second description',
      'the mail must hold the new description',
    );
    expectSafe(isDeepStrictEqual(await rowOf(otherId), other), 'the other mail must not change');
  });

  it('T376-78 the log hides the old and the new hash of a review', async () => {
    const spec = { customerId, deviceId, stationThen: stationId, line: 'CRS' } as const;
    const { id } = await insertEmailMessageSafe(db, reviewMailValues(spec));
    const { id: otherId } = await insertEmailMessageSafe(db, reviewMailValues(spec));
    const reviews = () => db.select().from(emailReviews).orderBy(asc(emailReviews.email_id));
    const save = (mailId: number, base: number, tower: 'LEFT' | 'RIGHT') =>
      call('put', `${mailId}/review`, {
        base_version: base,
        reading_hash: expectedHash(deviceId, tower),
        correct: answers('contact'),
        note: REVIEW_NOTE,
      });
    expect((await save(id, 0, 'LEFT')).status).toBe(200);
    expect((await save(otherId, 0, 'LEFT')).status).toBe(200);
    const [own, other] = await reviews();
    // The mail is read again and the tower is another one, so its hash changes.
    await awaitSensitiveDb(
      'read the mail again',
      db
        .update(emailMessages)
        .set({ parsed: reviewMailValues({ ...spec, tower: 'RIGHT' }).parsed ?? null })
        .where(eq(emailMessages.id, id)),
    );
    const afterId = await getMaxAuditId(db);

    expect((await save(id, 1, 'RIGHT')).status).toBe(200);
    await expectMaskedOnBothSides(afterId, 'email_review', id, ['reading_hash']);
    const [changed, untouched] = await reviews();
    expectSafe(
      own!.reading_hash === expectedHash(deviceId, 'LEFT') &&
        changed!.reading_hash === expectedHash(deviceId, 'RIGHT'),
      'the review must hold the new hash in the place of the old one',
    );
    expect([own!.version, changed!.version]).toEqual([1, 2]);
    expectSafe(isDeepStrictEqual(untouched, other), 'the other review must not change');
  });
});
