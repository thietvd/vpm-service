import { isDeepStrictEqual } from 'node:util';
import type { EmailDetailDto, EmailSourceDto } from '@vpm/shared';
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
