import {
  EMAIL_LAST_ERRORS,
  EMAIL_STATES,
  MANUAL_QUEUE_REASONS,
  SKIP_REASONS,
  type EmailLastError,
} from '@vpm/shared';
import { count, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  testSender,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { getPgError } from '../../src/db/pg-utils.js';
import { emailMessages, emailTemplates } from '../../src/modules/m5-tickets/email/schema.js';
import { insertTestCustomer } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';

async function pgErrorOf(run: () => PromiseLike<unknown>): Promise<string> {
  try {
    await run();
    return 'no error';
  } catch (err) {
    const pgErr = getPgError(err);
    return `${pgErr?.code ?? 'unknown'} ${pgErr?.constraint ?? ''}`.trim();
  }
}

describe('Email tables', { timeout: 60_000 }, () => {
  let testDb: TestDb;
  let customerId: number;
  let seq = 0;

  beforeAll(async () => {
    testDb = await createTestDb();
    customerId = (await insertTestCustomer(testDb.db, { name: 'Email Schema Bank' })).id;
  });

  afterAll(async () => {
    await testDb.close();
  });

  const insertMessage = (values: Partial<typeof emailMessages.$inferInsert> = {}) => {
    seq += 1;
    return testDb.db.insert(emailMessages).values({
      gmail_message_id: `file:schema-${seq}.eml`,
      sender: testSender('alerts'),
      subject: 'Test alert',
      received_at: new Date('2026-12-05T01:00:00.000Z'),
      ...values,
    });
  };

  const insertTemplate = (values: Partial<typeof emailTemplates.$inferInsert> = {}) => {
    seq += 1;
    return testDb.db.insert(emailTemplates).values({
      customer_id: customerId,
      code: `schema-${seq}`,
      name: 'Schema template',
      ...tmsTemplateDefinition([testSender('alerts')]),
      ...values,
    });
  };

  // Raw SQL so a pair the types forbid still reaches the CHECK.
  const insertStateReason = (state: string, reason: string | null) => {
    seq += 1;
    const at = new Date('2026-12-05T01:00:00.000Z');
    return testDb.db.execute(sql`
      INSERT INTO "email_message"
        ("gmail_message_id", "sender", "subject", "received_at", "state", "reason", "created_at", "updated_at")
      VALUES (${`file:pair-${seq}.eml`}, '', 'Test alert', ${at}, ${state}, ${reason}, ${at}, ${at})
    `);
  };

  it.each([
    ['BO_QUA', 'KHONG_KHOP_MAU'],
    ['BO_QUA', null],
    ['HANG_DOI_TAY', 'RE_FW'],
    ['HANG_DOI_TAY', null],
    ['DA_PHAN_TICH', 'RE_FW'],
    ['MOI', 'KHONG_KHOP_MAU'],
  ])('T01-04: rejects state %s with reason %s', async (state, reason) => {
    expect(await pgErrorOf(() => insertStateReason(state, reason))).toBe(
      '23514 email_message_reason_check',
    );
  });

  it('T01-04: accepts every state with exactly the reasons of the shared lists', async () => {
    const accepted: string[] = [];
    const expected: string[] = [];
    for (const state of EMAIL_STATES) {
      const reasons: readonly (string | null)[] =
        state === 'BO_QUA'
          ? SKIP_REASONS
          : state === 'HANG_DOI_TAY'
            ? MANUAL_QUEUE_REASONS
            : [null];
      expected.push(...reasons.map((reason) => `${state}/${reason}`));
      for (const reason of [...SKIP_REASONS, ...MANUAL_QUEUE_REASONS, null]) {
        if ((await pgErrorOf(() => insertStateReason(state, reason))) === 'no error') {
          accepted.push(`${state}/${reason}`);
        }
      }
    }
    expect(accepted).toEqual(expected);
    expect(accepted).toContain('HANG_DOI_TAY/KHAC_KHACH_HANG');
  });

  it('T01-04: rejects a state outside EMAIL_STATES', async () => {
    expect(await pgErrorOf(() => insertStateReason('XONG', null))).toBe(
      '23514 email_message_state_check',
    );
  });

  it('T01-05: rejects a second message with the same gmail_message_id', async () => {
    const gmail_message_id = 'file:same.eml';
    expect(await pgErrorOf(() => insertMessage({ gmail_message_id }))).toBe('no error');
    expect(await pgErrorOf(() => insertMessage({ gmail_message_id }))).toBe(
      '23505 email_message_gmail_message_id_unique',
    );
  });

  it('T01-05: accepts two messages with the same rfc_message_id', async () => {
    const rfc_message_id = `<${testSender('same')}>`;
    expect(await pgErrorOf(() => insertMessage({ rfc_message_id }))).toBe('no error');
    expect(await pgErrorOf(() => insertMessage({ rfc_message_id }))).toBe('no error');
  });

  it('fills the defaults of a new message', async () => {
    const [row] = await awaitSensitiveDb('insert a message', insertMessage().returning());
    expect({
      state: row?.state,
      reason: row?.reason,
      retry_count: row?.retry_count,
      has_attachment: row?.has_attachment,
    }).toEqual({
      state: 'MOI',
      reason: null,
      retry_count: 0,
      has_attachment: null,
    });
    expectSafe(
      Array.isArray(row?.recipients) && row.recipients.length === 0,
      'recipients of a new message is not an empty array',
    );
  });

  it('T01-05: rejects a sender that is not lowercase and accepts an empty one', async () => {
    expect(await pgErrorOf(() => insertMessage({ sender: testSender('Alerts') }))).toBe(
      '23514 email_message_sender_check',
    );
    expect(await pgErrorOf(() => insertMessage({ sender: '' }))).toBe('no error');
  });

  it('T01-05: last_error only holds a known code', async () => {
    for (const last_error of [null, ...EMAIL_LAST_ERRORS]) {
      expect(await pgErrorOf(() => insertMessage({ last_error }))).toBe('no error');
    }
    for (const bad of ['', 'eml_fetch_failed', 'connect ECONNREFUSED']) {
      expect(
        await pgErrorOf(() => insertMessage({ last_error: bad as unknown as EmailLastError })),
      ).toBe('23514 email_message_last_error_check');
    }
  });

  it('checks code, version, mode and customer of a template', async () => {
    expect(await pgErrorOf(() => insertTemplate({ code: 'a1' }))).toBe('no error');
    expect(await pgErrorOf(() => insertTemplate({ code: `a${'b'.repeat(48)}` }))).toBe('no error');
    for (const code of ['', 'a', '-ab', 'Tpbank', 'tp_bank', `a${'b'.repeat(49)}`]) {
      expect(await pgErrorOf(() => insertTemplate({ code }))).toBe(
        '23514 email_template_code_format_check',
      );
    }
    expect(await pgErrorOf(() => insertTemplate({ code: 'a1' }))).toBe(
      '23505 email_template_code_unique',
    );
    expect(await pgErrorOf(() => insertTemplate({ version: 0 }))).toBe(
      '23514 email_template_version_check',
    );
    expect(await pgErrorOf(() => insertTemplate({ mode: 'ON' as 'OFF' }))).toBe(
      '23514 email_template_mode_check',
    );
    expect(await pgErrorOf(() => insertTemplate({ customer_id: 999_999 }))).toBe(
      '23503 email_template_customer_id_customer_id_fk',
    );
    const [total] = await testDb.db.select({ n: count() }).from(emailTemplates);
    expect(total?.n).toBe(2);
  });
});
