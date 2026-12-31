import { isDeepStrictEqual } from 'node:util';
import type { EmailDetailDto, EmailHealthDto, EmailSourceDto } from '@vpm/shared';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadExpected } from '../../../../packages/email-parser/test/load-samples.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { captureOutput } from './email-log.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from './rbac.js';
import { createEmailSeeder, type EmailSeeder } from './seed-emails.js';
import { createTestApp, type TestApp } from './test-app.js';
import { awaitSensitiveRequest } from './writer-verification.js';

const SAMPLES = loadExpected() as Record<string, string | null>[];
const ASSIGNED = SAMPLES.find(
  (sample) => sample['step'] === 'Assigned' && !sample['queue_reason'],
)!;
const SKIPPED = SAMPLES.find((sample) => sample['filter_action'] === 'BO_QUA')!;

/** What the `seedEmails` command of `web-server.ts` does for the Playwright tests. */
describe('createEmailSeeder', { timeout: 60_000 }, () => {
  const files = [ASSIGNED['file']!, SKIPPED['file']!];
  let testApp: TestApp;
  let seeder: EmailSeeder;
  let viewer: LoggedInTestUser;
  let devices: { terminal_no: string; station_id: number }[];

  beforeAll(async () => {
    testApp = await createTestApp();
    seeder = await createEmailSeeder(testApp);
    viewer = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'seed.viewer',
      roleCodes: ['COORD'],
      all_stations: true,
    });
    const station = await insertTestStation(testApp.db, { name: 'Seed station' });
    devices = [{ terminal_no: ASSIGNED['terminal_no']!, station_id: station.id }];
  });

  afterAll(async () => {
    await seeder.close();
    await testApp.close();
  });

  const get = async <T>(path: string) => {
    const res = await awaitSensitiveRequest(
      'GET a seeded mail',
      request(testApp.app.getHttpServer())
        .get(`/api/v1/emails/${path}`)
        .set('Cookie', viewer.cookie),
    );
    expect(res.status).toBe(200);
    return res.body as T;
  };

  it('puts sample mails through the real pipeline; the API reads the same store', async () => {
    const { customer_id, emails } = await seeder.seed({ files, equipment: devices });
    const isInOrder = isDeepStrictEqual(
      emails.map(({ file }) => file),
      files,
    );
    expectSafe(isInOrder, 'not the files that were asked for');
    const [assigned, skipped] = emails;

    const mail = await get<EmailDetailDto>(`${assigned!.id}`);
    expectSafe(mail.state === 'DA_PHAN_TICH', 'the mail was not analysed');
    expectSafe(mail.customer?.id === customer_id, 'another customer');
    expectSafe(mail.equipment?.station.name === 'Seed station', 'the device did not match');
    const { blocks } = await get<EmailSourceDto>(`${assigned!.id}/source`);
    expect(blocks.some(({ kind }) => kind === 'table')).toBe(true);
    expectSafe((await get<EmailDetailDto>(`${skipped!.id}`)).state === 'BO_QUA', 'not skipped');
  });

  it('gives the same ids for files it already has and adds no second device', async () => {
    const first = await seeder.seed({ files, equipment: devices });
    const again = await seeder.seed({ files: files.toReversed(), equipment: devices });
    expect(again.customer_id).toBe(first.customer_id);
    expectSafe(isDeepStrictEqual(again.emails, first.emails.toReversed()), 'other mails');
    const known = await testApp.db
      .select({ id: equipment.id })
      .from(equipment)
      .where(eq(equipment.terminal_no, devices[0]!.terminal_no));
    expect(known.length).toBe(1);
  });

  it('fails with a fixed message for a file that is not a sample', async () => {
    let message = 'no error';
    await captureOutput(async () => {
      try {
        await seeder.seed({ files: ['no-such-file.eml'], equipment: [] });
      } catch (err) {
        message = err instanceof Error ? err.message : 'not an error';
      }
    });
    expectSafe(message === 'SAMPLE_MAIL_NOT_FOUND', 'not the fixed message');
  });
});

/** The mails and numbers of `T376-117` in `email-health.spec.ts`. */
describe('createEmailSeeder: time of receipt and template', { timeout: 60_000 }, () => {
  let testApp: TestApp;
  let seeder: EmailSeeder;
  let admin: LoggedInTestUser;

  beforeAll(async () => {
    testApp = await createTestApp();
    seeder = await createEmailSeeder(testApp);
    admin = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'seed.admin',
      roleCodes: ['ADMIN'],
      all_stations: true,
    });
  }, 30_000);

  afterAll(async () => {
    await seeder?.close();
    await testApp?.close();
  });

  it('counts each mail for the template that was named, and only the recent ones in the last day', async () => {
    const received_at = new Date(Date.now() - 90 * 60_000).toISOString();
    const other = 'tpbank-tms-2';
    await seeder.seed({
      files: [
        'sample-001-vtm-arrived.eml',
        'sample-012-vtm-arrived.eml',
        'sample-014-vtm-arrived.eml',
        'sample-006-device-no-table.eml',
      ],
      equipment: [],
      received_at,
    });
    await seeder.seed({ files: ['sample-003-vtm-assigned.eml'], equipment: [] });
    await seeder.seed({
      files: [
        'sample-017-vtm-pending-arrival.eml',
        'sample-019-vtm-pending-arrival.eml',
        'sample-024-cdm-arrived.eml',
        'sample-002-vtm-assigned.eml',
        'sample-052-device-no-table.eml',
      ],
      equipment: [],
      received_at,
      template: other,
    });
    await seeder.seed({ files: ['sample-004-vtm-assigned.eml'], equipment: [], template: other });
    // No name is the first template again.
    await seeder.seed({ files: [], equipment: [] });
    await seeder.seed({ files: ['sample-007-vtm-assigned.eml'], equipment: [], received_at });

    const res = await awaitSensitiveRequest(
      'GET the health of the mailbox',
      request(testApp.app.getHttpServer()).get('/api/v1/emails/health').set('Cookie', admin.cookie),
    );
    expect(res.status).toBe(200);
    const { queue, last_24h, templates } = res.body as EmailHealthDto;
    expect(templates.map((row) => [row.processed_24h, row.queued_24h])).toEqual([
      [5, 2],
      [5, 2],
    ]);
    expect([last_24h.received, last_24h.skipped, queue.waiting]).toEqual([10, 0, 6]);
  });
});
