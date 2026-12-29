import {
  EMAIL_LAST_ERRORS,
  EMAIL_STATES,
  MANUAL_QUEUE_REASONS,
  SKIP_REASONS,
  type EmailLastError,
} from '@vpm/shared';
import { count, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  testSender,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { getPgError } from '../../src/db/pg-utils.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import {
  MAIL_SOURCE_ERRORS,
  type MailSourceErrorCode,
} from '../../src/modules/m5-tickets/email/mail-source.js';
import {
  emailMessages,
  emailReviews,
  emailTemplates,
  mailSourceStates,
  type EmailManualEditV1,
} from '../../src/modules/m5-tickets/email/schema.js';
import { emlKeyOf, isEmlKeyOf } from '../../src/storage/eml-store.js';
import { insertTestCustomer, insertTestStation } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import { insertTestUser } from '../helpers/test-user.js';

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
    const refused = reason === 'TU_CHOI_THU_CONG';
    return testDb.db.execute(sql`
      INSERT INTO "email_message"
        ("gmail_message_id", "sender", "subject", "received_at", "state", "reason", "ignored_at", "ignored_note", "created_at", "updated_at")
      VALUES (${`file:pair-${seq}.eml`}, '', 'Test alert', ${at}, ${state}, ${reason}, ${refused ? at : null}, ${refused ? 'Test note' : null}, ${at}, ${at})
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

  it('#275: a mail has a file or the time its file was deleted, never both', async () => {
    const receivedAt = new Date('2026-12-05T01:00:00.000Z');
    const eml_deleted_at = new Date('2028-12-26T03:00:00.000Z');
    const withOwnKey = () => {
      const gmail_message_id = `file:schema-${seq + 1}.eml`;
      return { gmail_message_id, eml_path: emlKeyOf(gmail_message_id, receivedAt) };
    };
    const validCases: Array<() => Partial<typeof emailMessages.$inferInsert>> = [
      () => ({}),
      () => withOwnKey(),
      () => ({ eml_deleted_at }),
    ];
    for (const makeValues of validCases) {
      const values = makeValues();
      const [row] = await awaitSensitiveDb(
        'insert message for eml_deleted_at check',
        insertMessage(values).returning({
          gmail_message_id: emailMessages.gmail_message_id,
          eml_path: emailMessages.eml_path,
        }),
      );
      if (values.eml_path !== undefined) {
        expectSafe(
          row !== undefined &&
            row.eml_path !== null &&
            isEmlKeyOf(row.eml_path, row.gmail_message_id),
          '#275: eml_path must belong to the inserted row gmail_message_id',
        );
      }
    }
    expect(await pgErrorOf(() => insertMessage({ ...withOwnKey(), eml_deleted_at }))).toBe(
      '23514 email_message_eml_deleted_at_check',
    );
  });

  describe('#228 T01-04: manual edit and refusal', () => {
    const at = new Date('2026-12-05T02:00:00.000Z');
    const manual_edit: EmailManualEditV1 = {
      v: 1,
      reference_no: null,
      fault_start_time: null,
      fault_description: null,
      tower: 'LEFT',
      contact_name: null,
      contact_phone: null,
    };
    const refused = { state: 'BO_QUA', reason: 'TU_CHOI_THU_CONG' } as const;
    let deviceId: number;

    beforeAll(async () => {
      const station = await insertTestStation(testDb.db, { name: 'Email Schema Station' });
      const [device] = await testDb.db
        .insert(equipment)
        .values({
          serial_no: 'SN-EMAIL-SCHEMA',
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: station.id,
        })
        .returning({ id: equipment.id });
      deviceId = device!.id;
    });

    it('accepts complete values', async () => {
      const complete: Partial<typeof emailMessages.$inferInsert>[] = [
        { manual_edit, manual_edited_at: at },
        { manual_edit, manual_edited_at: at, manual_equipment_id: deviceId },
        { ...refused, ignored_at: at, ignored_note: 'Test note' },
        { state: 'BO_QUA', reason: 'RE_FW' },
        { version: 2 },
      ];
      for (const values of complete) {
        expect(await pgErrorOf(() => insertMessage(values))).toBe('no error');
      }
    });

    it.each<[string, () => Partial<typeof emailMessages.$inferInsert>, string]>([
      [
        'manual_equipment_id without manual_edit',
        () => ({ manual_equipment_id: deviceId }),
        'manual_equipment_id',
      ],
      ['manual_edit without manual_edited_at', () => ({ manual_edit }), 'manual_edited_at'],
      [
        'manual_edited_at without manual_edit',
        () => ({ manual_edited_at: at }),
        'manual_edited_at',
      ],
      ['TU_CHOI_THU_CONG without ignored_at', () => refused, 'ignored_reason'],
      [
        'ignored_at without a reason',
        () => ({ ignored_at: at, ignored_note: 'Test note' }),
        'ignored_reason',
      ],
      [
        'ignored_at with the reason RE_FW',
        () => ({
          state: 'BO_QUA',
          reason: 'RE_FW',
          ignored_at: at,
          ignored_note: 'Test note',
        }),
        'ignored_reason',
      ],
      ['ignored_at without ignored_note', () => ({ ...refused, ignored_at: at }), 'ignored_note'],
      ['ignored_note without ignored_at', () => ({ ignored_note: 'Test note' }), 'ignored_note'],
      ['version 0', () => ({ version: 0 }), 'version'],
    ])('rejects %s', async (_name, values, constraint) => {
      expect(await pgErrorOf(() => insertMessage(values()))).toBe(
        `23514 email_message_${constraint}_check`,
      );
    });
  });

  describe('#287: mail_source_state', () => {
    const at = new Date('2026-12-28T01:00:00.000Z');
    const insertState = (values: Partial<typeof mailSourceStates.$inferInsert> = {}) => {
      seq += 1;
      return testDb.db
        .insert(mailSourceStates)
        .values({ source: `box-${seq}`, first_started_at: at, last_started_at: at, ...values });
    };

    it('accepts every error of the list, with its time, and complete values', async () => {
      const complete: Partial<typeof mailSourceStates.$inferInsert>[] = [
        {},
        { last_success_at: at },
        ...MAIL_SOURCE_ERRORS.map((last_error) => ({ last_error, last_error_at: at })),
        { failure_count: 3 },
        { source: '0' },
        { source: `a${'-'.repeat(30)}` },
      ];
      for (const values of complete) {
        expect(await pgErrorOf(() => insertState(values))).toBe('no error');
      }
    });

    it.each<[string, Partial<typeof mailSourceStates.$inferInsert>, string]>([
      ['an error without its time', { last_error: 'MAILBOX_LIST_FAILED' }, 'last_error_at'],
      ['a time without its error', { last_error_at: at }, 'last_error_at'],
      [
        'an error that is not in the list',
        { last_error: 'EML_FETCH_FAILED' as unknown as MailSourceErrorCode, last_error_at: at },
        'last_error',
      ],
      ['a negative count', { failure_count: -1 }, 'failure_count'],
      ['an empty source', { source: '' }, 'source'],
      ['a source that starts with a hyphen', { source: '-box' }, 'source'],
      ['a source with a capital letter', { source: 'Box' }, 'source'],
      ['a source that looks like an address', { source: 'box@example' }, 'source'],
      ['a source of 32 characters', { source: 'a'.repeat(32) }, 'source'],
    ])('rejects %s', async (_name, values, constraint) => {
      expect(await pgErrorOf(() => insertState(values))).toBe(
        `23514 mail_source_state_${constraint}_check`,
      );
    });

    it('holds one row for each source', async () => {
      expect(await pgErrorOf(() => insertState({ source: 'same' }))).toBe('no error');
      expect(await pgErrorOf(() => insertState({ source: 'same' }))).toBe(
        '23505 mail_source_state_pkey',
      );
    });
  });

  describe('#294: email_review', () => {
    let userId: number;

    beforeAll(async () => {
      userId = (await insertTestUser(testDb.db, { username: 'schema.reviewer' })).id;
    });

    /** Of a new mail each time, unless `values` names one. */
    const insertReview = async (values: Partial<typeof emailReviews.$inferInsert> = {}) => {
      const [mail] = await awaitSensitiveDb(
        'insert a message',
        insertMessage().returning({ id: emailMessages.id }),
      );
      const email_id = values.email_id ?? mail!.id;
      const error = await pgErrorOf(() =>
        testDb.db.insert(emailReviews).values({
          reading_hash: '0123456789abcdef'.repeat(4),
          correct: {} as (typeof emailReviews.$inferInsert)['correct'],
          reviewed_by: userId,
          reviewed_at: new Date('2026-12-10T01:00:00.000Z'),
          ...values,
          email_id,
        }),
      );
      return { email_id, error };
    };

    it('holds one row for each mail, and a mail with a review cannot be deleted', async () => {
      const { email_id, error } = await insertReview();
      expect(error).toBe('no error');
      expect((await insertReview({ email_id })).error).toBe('23505 email_review_pkey');
      expect(
        await pgErrorOf(() =>
          testDb.db.delete(emailMessages).where(eq(emailMessages.id, email_id)),
        ),
      ).toBe('23503 email_review_email_id_email_message_id_fk');
    });

    it.each<[string, Partial<typeof emailReviews.$inferInsert>, string]>([
      ['version 0', { version: 0 }, '23514 email_review_version_check'],
      ['a short hash', { reading_hash: 'a'.repeat(63) }, '23514 email_review_reading_hash_check'],
      ['a long hash', { reading_hash: 'a'.repeat(65) }, '23514 email_review_reading_hash_check'],
      [
        'a hash in capital letters',
        { reading_hash: 'A'.repeat(64) },
        '23514 email_review_reading_hash_check',
      ],
      ['an unknown mail', { email_id: 999_999 }, '23503 email_review_email_id_email_message_id_fk'],
      ['an unknown person', { reviewed_by: 999_999 }, '23503 email_review_reviewed_by_user_id_fk'],
    ])('rejects %s', async (_name, values, wanted) => {
      expect((await insertReview(values)).error).toBe(wanted);
    });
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
