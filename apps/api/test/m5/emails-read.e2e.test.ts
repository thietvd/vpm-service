import { isDeepStrictEqual } from 'node:util';
import type {
  EmailDetailDto,
  EmailListItemDto,
  EmailSourceBlock,
  EmailSourceDto,
  Page,
  ParsedEmailV1,
} from '@vpm/shared';
import request from 'supertest';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { tmsTemplateDefinition } from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import { ApiError } from '../../src/common/errors.js';
import { Slots } from '../../src/common/slots.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { EmailQueryService } from '../../src/modules/m5-tickets/email/email-query.service.js';
import { emailMessages, emailTemplates } from '../../src/modules/m5-tickets/email/schema.js';
import { emlKeyOf } from '../../src/storage/eml-store.js';
import { captureOutput, unexpectedLogLines } from '../helpers/email-log.js';
import { NOTHING_CORRECTED } from '../helpers/email-visibility-mails.js';
import { MemoryEmlStore } from '../helpers/memory-eml-store.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import { awaitSensitiveRequest, capturePerTxSql } from '../helpers/writer-verification.js';

type NewMail = Partial<typeof emailMessages.$inferInsert>;

const AT = new Date('2026-11-01T01:00:00Z');
const EDITED = { manual_edit: NOTHING_CORRECTED, manual_edited_at: AT };
const QUEUED = { state: 'HANG_DOI_TAY', reason: 'KHONG_KHOP_MAU' } as const;
/** Only the field that the list reads. */
const parsedWith = (terminal_no: string) => ({ v: 1, terminal_no }) as ParsedEmailV1;
/** Fake text of a mail that must appear neither in an answer nor in the log. */
const PRIVATE = 'private-line of person@example.com in C:\\mails\\a.eml';
const emlOf = (type: string, body: string) => Buffer.from(`Content-Type: ${type}\r\n\r\n${body}`);

describe('Reading mails through the API (#229)', { timeout: 60_000 }, () => {
  const store = new MemoryEmlStore();
  /** Id of each mail, by the name the test gives it. */
  const mailIds = new Map<string, number>();
  let testApp: TestApp;
  let viewer: LoggedInTestUser;
  let customers: { id: number; name: string }[];
  let templates: { on: number; off: number; renamed: number };

  const addMail = async (name: string, values: NewMail) => {
    const [row] = await awaitSensitiveDb(
      'insert a mail',
      testApp.db
        .insert(emailMessages)
        .values({
          gmail_message_id: `file:read-${name}.eml`,
          sender: 'alerts@example.com',
          subject: 'Other',
          received_at: AT,
          ...values,
        })
        .returning({ id: emailMessages.id }),
    );
    mailIds.set(name, row!.id);
    return row!.id;
  };
  /** A mail with this file, or without one when `eml` is null. */
  const addSource = (name: string, eml: Buffer | null, values: NewMail = {}) => {
    const key = emlKeyOf(`file:read-${name}.eml`, AT);
    if (eml !== null) {
      store.stored.set(key, eml);
    }
    return addMail(name, { eml_path: key, ...values });
  };
  const get = (path: string, user = viewer) =>
    awaitSensitiveRequest(
      'GET a mail',
      request(testApp.app.getHttpServer()).get(`/api/v1/emails${path}`).set('Cookie', user.cookie),
    );
  const read = async <T>(path: string) => {
    const res = await get(path);
    expect(res.status).toBe(200);
    return res.body as T;
  };
  const expectMails = async (path: string, names: string[], label: string, total?: number) => {
    const page = await read<Page<EmailListItemDto>>(path);
    expectExactIdSet(
      page.items.map(({ id }) => id),
      names.map((name) => mailIds.get(name)!),
      label,
      { ordered: true },
    );
    expect(page.total).toBe(total ?? names.length);
  };

  beforeAll(async () => {
    testApp = await createTestApp({ emlStore: store });
    const { db } = testApp;
    viewer = await createAndLoginUser(db, testApp.app.getHttpServer(), {
      username: 'mailbox.reader',
      roleCodes: ['COORD'],
      all_stations: true,
    });
    customers = [
      await insertTestCustomer(db, { name: 'Mail Bank 1' }),
      await insertTestCustomer(db, { name: 'Mail Bank 2' }),
    ];
    const addTemplate = async (code: string, mode: 'OFF' | 'CHAY_THU', addressColumn?: string) => {
      const { condition, fields, options, defaults } = tmsTemplateDefinition();
      if (addressColumn !== undefined) {
        fields.address.column = addressColumn;
      }
      const [row] = await awaitSensitiveDb(
        'insert a template',
        db
          .insert(emailTemplates)
          .values({
            customer_id: customers[0]!.id,
            code,
            name: `Template ${code}`,
            mode,
            condition,
            fields,
            options,
            defaults,
          })
          .returning({ id: emailTemplates.id }),
      );
      return row!.id;
    };
    templates = {
      on: await addTemplate('on', 'CHAY_THU'),
      off: await addTemplate('off', 'OFF'),
      renamed: await addTemplate('renamed', 'CHAY_THU', 'Place'),
    };
  });

  afterAll(async () => {
    await testApp.close();
  });

  describe('T02-05: filters of GET /emails', () => {
    beforeAll(async () => {
      const [first, second] = customers;
      const at = (time: string) => ({ received_at: new Date(time) });
      // 5 December in Viet Nam is from 17:00 UTC on the 4th to 17:00 UTC on the 5th.
      await addMail('day-before', at('2026-12-04T16:59:59Z'));
      await addMail('day-start', at('2026-12-04T17:00:00Z'));
      await addMail('day-end', at('2026-12-05T16:59:59Z'));
      await addMail('day-after', at('2026-12-05T17:00:00Z'));
      await addMail('percent', {
        state: 'DA_PHAN_TICH',
        lifecycle: 'TAO_MOI',
        customer_id: first!.id,
        subject: 'Load 100% now',
        ...at('2026-12-10T01:00:00Z'),
      });
      await addMail('no-percent', {
        ...QUEUED,
        customer_id: second!.id,
        subject: 'Load 1000 now',
        lifecycle: 'KHONG_KHOP_MAU',
        ...at('2026-12-10T02:00:00Z'),
      });
      await addMail('underscore', {
        state: 'BO_QUA',
        reason: 'RE_FW',
        sender: 'x_y@example.com',
        ...at('2026-12-10T03:00:00Z'),
      });
      await addMail('no-underscore', {
        sender: 'xzy@example.com',
        reference_no: 'INC000000000777',
        ...at('2026-12-10T04:00:00Z'),
      });
      await addMail('terminal', {
        parsed: parsedWith('00900042'),
        subject: 'Lỗi thẻ',
        ...at('2026-12-10T04:00:00Z'),
      });
      await addMail('backslash', { subject: 'Path C:\\x', ...at('2026-12-11T01:00:00Z') });
      await addMail('no-backslash', { subject: 'Path C:x', ...at('2026-12-11T02:00:00Z') });
    });

    const DAY = 'received_from=2026-12-10&received_to=2026-12-10';
    it.each([
      [
        'no filter but the day',
        '',
        ['terminal', 'no-underscore', 'underscore', 'no-percent', 'percent'],
      ],
      ['state', '&state=MOI', ['terminal', 'no-underscore']],
      ['reason', '&reason=RE_FW', ['underscore']],
      ['lifecycle', '&lifecycle=TAO_MOI', ['percent']],
      ['an unknown lifecycle', '&lifecycle=X', []],
      ['q with %', '&q=100%25', ['percent']],
      ['q in the subject, any case', '&q=load', ['no-percent', 'percent']],
      ['q with _ in the sender', '&q=x_y', ['underscore']],
      ['q in the incident code', '&q=inc000000000777', ['no-underscore']],
      ['q in the terminal number', '&q=00900042', ['terminal']],
      [
        'q in decomposed form',
        `&q=${encodeURIComponent('lỗi thẻ'.normalize('NFD'))}`,
        ['terminal'],
      ],
      ['two filters', '&state=MOI&q=load', []],
    ])('T02-05 filter: %s', async (_name, query, names) => {
      await expectMails(`?${DAY}${query}`, names, 'T02-05 filter');
    });

    it('q with a backslash', async () => {
      await expectMails(`?q=${encodeURIComponent('C:\\x')}`, ['backslash'], 'T02-05 backslash');
    });

    it('customer_id', async () => {
      await expectMails(
        `?${DAY}&customer_id=${customers[1]!.id}`,
        ['no-percent'],
        'T02-05 customer',
      );
    });

    it('a day is from 00:00 to 24:00 at +07:00', async () => {
      const on = '2026-12-05';
      await expectMails(
        `?received_from=${on}&received_to=${on}`,
        ['day-end', 'day-start'],
        'T02-05 one day',
      );
      await expectMails(
        `?received_to=${on}&received_from=2026-12-01`,
        ['day-end', 'day-start', 'day-before'],
        'T02-05 last day',
      );
    });

    it('total counts every page', async () => {
      await expectMails(`?${DAY}&page_size=2`, ['terminal', 'no-underscore'], 'T02-05 page 1', 5);
      await expectMails(`?${DAY}&page_size=2&page=3`, ['percent'], 'T02-05 page 3', 5);
      await expectMails(`?${DAY}&page_size=2&page=4`, [], 'T02-05 page 4', 5);
    });

    it('times are at +07:00', async () => {
      const { items } = await read<Page<EmailListItemDto>>(`?${DAY}&q=100%25`);
      expectSafe(items[0]?.received_at === '2026-12-10T08:00:00+07:00', 'the time is different');
      expectSafe(items[0]?.customer?.name === 'Mail Bank 1', 'the customer is different');
    });
  });

  describe('T02-06: GET /emails/queue', () => {
    beforeAll(async () => {
      const subject = 'Queue test';
      const waiting = (hour: number, values: NewMail = QUEUED) => ({
        subject,
        received_at: new Date(Date.UTC(2026, 9, 1, hour)),
        ...values,
      });
      await addMail('wait-last', waiting(9));
      await addMail('wait-first', waiting(1));
      await addMail('wait-tie-1', waiting(5));
      await addMail('wait-tie-2', waiting(5));
      await addMail('edited', waiting(3, { ...QUEUED, ...EDITED }));
      await addMail('other-reason', waiting(2, { ...QUEUED, reason: 'NHIEU_THIET_BI' }));
      await addMail('not-waiting', waiting(4, { state: 'DA_PHAN_TICH' }));
      await addMail('not-waiting-edited', waiting(4, { state: 'DA_PHAN_TICH', ...EDITED }));
    });

    it.each([
      [
        'the longest waiting first, without the edited ones',
        '',
        ['wait-first', 'other-reason', 'wait-tie-1', 'wait-tie-2', 'wait-last'],
      ],
      [
        'handled=false is the default',
        '&handled=false',
        ['wait-first', 'other-reason', 'wait-tie-1', 'wait-tie-2', 'wait-last'],
      ],
      ['only the edited ones', '&handled=true', ['edited']],
      ['reason', '&reason=NHIEU_THIET_BI', ['other-reason']],
    ])('T02-06 queue: %s', async (_name, query, names) => {
      await expectMails(`/queue?q=queue${query}`, names, 'T02-06');
    });
  });

  describe('T02-07: GET /emails/{id}', () => {
    /** A mail that allows every action; each case changes one thing. */
    const full = (name: string): NewMail => ({
      ...QUEUED,
      customer_id: customers[0]!.id,
      template_id: templates.on,
      eml_path: emlKeyOf(`file:read-${name}.eml`, AT),
    });
    const REFUSED = {
      state: 'BO_QUA',
      reason: 'TU_CHOI_THU_CONG',
      ignored_at: AT,
      ignored_note: 'Test note',
    } as const;
    const stateOnly = (state: NonNullable<NewMail['state']>) => (): NewMail => ({
      state,
      reason: null,
    });

    it.each<[string, () => NewMail, string[]]>([
      ['waits for a person', () => ({}), ['EDIT', 'IGNORE', 'REPROCESS']],
      ['no customer', () => ({ customer_id: null }), ['IGNORE']],
      ['template OFF', () => ({ template_id: templates.off }), ['EDIT', 'IGNORE']],
      ['no template', () => ({ template_id: null }), ['EDIT', 'IGNORE']],
      ['no file', () => ({ eml_path: null }), ['EDIT', 'IGNORE']],
      ['MOI', stateOnly('MOI'), ['REPROCESS']],
      ['DA_PHAN_TICH', stateOnly('DA_PHAN_TICH'), ['REPROCESS']],
      ['refused by a person', () => REFUSED, []],
      ['skipped by the filter', () => ({ state: 'BO_QUA', reason: 'RE_FW' }), []],
      ['CHO_XAC_NHAN', stateOnly('CHO_XAC_NHAN'), []],
      ['TRUNG', stateOnly('TRUNG'), []],
      ['DA_CAP_NHAT_TICKET', stateOnly('DA_CAP_NHAT_TICKET'), []],
      ['TMS_KHONG_KHOP', stateOnly('TMS_KHONG_KHOP'), []],
      ['DA_TAO_TICKET', stateOnly('DA_TAO_TICKET'), []],
      ['LOI', stateOnly('LOI'), []],
    ])('allowed_actions: %s', async (name, change, actions) => {
      const mailName = `actions ${name}`;
      const id = await addMail(mailName, { ...full(mailName), ...change() });
      const { allowed_actions } = await read<EmailDetailDto>(`/${id}`);
      expect(allowed_actions).toEqual(actions);
    });

    it('gives the fields of the contract and none of the internal ones', async () => {
      const editor = await insertTestUser(testApp.db, {
        username: 'mail.editor',
        full_name: 'Mail Editor',
        all_stations: true,
      });
      const id = await addMail('detail', {
        ...full('detail'),
        ...REFUSED,
        ignored_by: editor.id,
        manual_edit: { ...NOTHING_CORRECTED, fault_start_time: '2026-12-09T02:00:00.000Z' },
        manual_edited_at: AT,
        manual_edited_by: editor.id,
        template_version: 3,
        recipients: ['to@example.com'],
        rfc_message_id: '<read-detail@example.invalid>',
        header_date: AT,
        processed_at: AT,
        auth_result: { spf: 'pass', dkim: null, dmarc: 'fail' },
        parsed: parsedWith('00900077'),
        has_attachment: true,
        last_error: 'PARSE_FAILED',
        retry_count: 2,
        version: 5,
      });
      const mail = await read<EmailDetailDto>(`/${id}`);
      const by = { id: editor.id, full_name: 'Mail Editor' };
      const at = '2026-11-01T08:00:00+07:00';
      const expected: Partial<EmailDetailDto> = {
        id,
        header_date: at,
        processed_at: at,
        auth_result: { spf: 'pass', dkim: null, dmarc: 'fail' },
        has_attachment: true,
        has_source: true,
        source_deleted_at: null,
        template: { id: templates.on, name: 'Template on', version: 3 },
        parsed: parsedWith('00900077'),
        terminal_no: '00900077',
        manual: {
          equipment: null,
          equipment_hidden: false,
          reference_no: null,
          fault_start_time: '2026-12-09T09:00:00+07:00',
          fault_description: null,
          tower: null,
          contact_name: null,
          contact_phone: null,
          edited_by: by,
          edited_at: at,
        },
        has_manual_edit: true,
        ignored: { note: 'Test note', by, at },
        last_error: 'PARSE_FAILED',
        retry_count: 2,
        version: 5,
      };
      const wrong = Object.entries(expected)
        .filter(([key, value]) => !isDeepStrictEqual(mail[key as keyof EmailDetailDto], value))
        .map(([key]) => key);
      expect(wrong).toEqual([]);
      const internal = ['recipients', 'eml_path', 'gmail_message_id', 'rfc_message_id'];
      expect(internal.filter((key) => key in mail)).toEqual([]);
    });

    it('a mail without anything has nulls', async () => {
      const mail = await read<EmailDetailDto>(`/${await addMail('bare', {})}`);
      const { template, parsed, manual, ignored, auth_result, customer, has_source } = mail;
      expectSafe(
        [template, parsed, manual, ignored, auth_result, customer].every((val) => val === null) &&
          !has_source,
        'a missing part is not null',
      );
    });
  });

  describe('GET /emails/{id}/source', () => {
    afterEach(() => {
      store.failing = false;
      store.duringGet = null;
    });

    const expectSource = async (id: number, expected: EmailSourceDto) => {
      const source = await read<EmailSourceDto>(`/${id}/source`);
      expectSafe(isDeepStrictEqual(source, expected), 'the source is different');
    };
    const HEADER = ['ATM ID', 'Step', 'Address'];
    const tableOf = (header: string[]) =>
      `<table><tr>${header.map((name) => `<td>${name}</td>`).join('')}</tr></table>`;

    it.each<[string, () => Promise<number>, () => void]>([
      ['the store fails', () => addSource('fails', null), () => (store.failing = true)],
      [
        'the store fails with the text of the mail',
        () => addSource('fails-text', null),
        () => {
          store.duringGet = () => Promise.reject(new Error(PRIVATE));
        },
      ],
      // The store in memory gives `undefined`, which cannot be read as a mail.
      ['the file cannot be read', () => addSource('unreadable', null), () => {}],
      [
        'the mail has hundreds of nested parts',
        () => {
          const levels = Array.from(
            { length: 900 },
            (_, i) => `Content-Type: multipart/mixed; boundary=b${i}\r\n\r\n--b${i}\r\n`,
          );
          return addSource('nested', Buffer.from(`${levels.join('')}\r\n${PRIVATE}`));
        },
        () => {},
      ],
      [
        'the file is one byte over the limit for reading',
        () => addSource('huge', Buffer.concat([emlOf('text/plain', PRIVATE)], 50_000_030)),
        () => {},
      ],
    ])('T02-11: 503 and nothing of the mail when %s', async (_name, add, breakStore) => {
      const id = await add();
      breakStore();
      let res: Awaited<ReturnType<typeof get>> | undefined;
      const output = await captureOutput(async () => {
        res = await get(`/${id}/source`);
      });
      expect(res?.status).toBe(503);
      expectSafe(
        isDeepStrictEqual(res?.body, {
          code: 'EMAIL_SOURCE_UNAVAILABLE',
          message: 'Email source is not available',
        }),
        'T02-11: not the fixed answer',
      );
      expectSafe(
        output.includes(`email_message.id=${id}, code=EMAIL_SOURCE_UNAVAILABLE`),
        'T02-11: the failure is not logged',
      );
      expectSafe(unexpectedLogLines(output) === 0, 'T02-11: the log may hold only id and code');
    });

    // 50 000 000 bytes, and 29 that the encryption adds.
    it('reads a file of exactly the limit for reading', async () => {
      const eml = Buffer.concat([emlOf('text/plain', 'x\r\n')], 50_000_029);
      const id = await addSource('largest', eml);
      expect((await read<EmailSourceDto>(`/${id}/source`)).truncated).toBe(true);
    });

    describe('T02-19: two mails at a time', () => {
      let id: number;
      let releases: (() => void)[];
      let calls: MockInstance<Slots<number>['run']>;
      let service: EmailQueryService;

      beforeAll(async () => {
        id = await addSource('slots', emlOf('text/plain', 'x'));
        service = testApp.app.get(EmailQueryService, { strict: false });
      });
      beforeEach(() => {
        calls = vi.spyOn(Slots.prototype, 'run');
        releases = [];
        store.duringGet = () => {
          const { promise, resolve } = createDeferred<void>();
          releases.push(resolve);
          return promise;
        };
      });
      afterEach(() => {
        vi.useRealTimers();
        calls.mockRestore();
        // Also after a timeout, or the next tests would wait for these places.
        releaseAll();
      });

      const releaseAll = () => {
        store.duringGet = null;
        releases.forEach((release) => release());
      };
      const until = (list: () => number, count: number) =>
        vi.waitFor(() => expect(list()).toBe(count), { timeout: 10_000 });
      /** Sends requests, and waits until two are reading and the others have asked for a place. */
      const startRequests = async (count: number, user = viewer) => {
        const before = calls.mock.calls.length;
        const statuses = Promise.all(
          Array.from({ length: count }, async () => (await get(`/${id}/source`, user)).status),
        );
        await until(() => calls.mock.calls.length, before + count);
        await until(() => releases.length, 2);
        return { statuses };
      };
      const isUnavailable = (code: string, message: string) =>
        code === 'EMAIL_SOURCE_UNAVAILABLE' && message === 'Email source is not available';

      it('the third waits before anything of it is read', async () => {
        const visible = vi.spyOn(service, 'requireVisible');
        const { statuses } = await startRequests(3);
        try {
          // PGlite has one connection: a third transaction would have ended before this one.
          await read<EmailDetailDto>(`/${id}`);
          const forDetail = 1;
          expect([visible.mock.calls.length - forDetail, releases.length]).toEqual([2, 2]);
          releases[0]!();
          await until(() => releases.length, 3);
        } finally {
          visible.mockRestore();
          releaseAll();
        }
        expect(await statuses).toEqual([200, 200, 200]);
      });

      it('one person has at most three; someone else may still wait', async () => {
        const other = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
          username: 'mailbox.reader.2',
          roleCodes: ['COORD'],
          all_stations: true,
        });
        const mine = await startRequests(3);
        try {
          let res: Awaited<ReturnType<typeof get>> | undefined;
          const output = await captureOutput(async () => {
            res = await get(`/${id}/source`);
          });
          expect(res?.status).toBe(503);
          const { code, message } = res!.body as { code: string; message: string };
          expectSafe(isUnavailable(code, message), 'not the fixed answer');
          expectSafe(
            output.includes(`email_message.id=${id}, code=EMAIL_SOURCE_UNAVAILABLE`) &&
              unexpectedLogLines(output) === 0,
            'not the fixed line in the log',
          );
          const theirs = await startRequests(1, other);
          releaseAll();
          expect([await mine.statuses, await theirs.statuses]).toEqual([[200, 200, 200], [200]]);
        } finally {
          releaseAll();
        }
        expect((await get(`/${id}/source`)).status).toBe(200);
      });

      it('twenty may wait, for 15 seconds', async () => {
        const { statuses } = await startRequests(2);
        const outcomes: string[] = [];
        // Users that do not exist: their rights are checked only after the wait.
        const ask = async (userId: number) => {
          try {
            await service.getSource(id, {
              userId,
              sessionId: 'x',
              actor: { userId, source: 'WEB' },
            });
            outcomes.push('read');
          } catch (err) {
            outcomes.push(
              err instanceof ApiError && err.status === 503 && isUnavailable(err.code, err.message)
                ? 'unavailable'
                : 'another error',
            );
          }
        };
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          const output = await captureOutput(async () => {
            const waiting = Array.from({ length: 20 }, (_, i) => ask(1_000 + i));
            await ask(2_000);
            expect(outcomes).toEqual(['unavailable']);
            await vi.advanceTimersByTimeAsync(14_999);
            expect(outcomes.length).toBe(1);
            await vi.advanceTimersByTimeAsync(1);
            await Promise.all(waiting);
          });
          expect(outcomes).toEqual(Array.from({ length: 21 }, () => 'unavailable'));
          expectSafe(unexpectedLogLines(output) === 0, 'the log may hold only id and code');
        } finally {
          vi.useRealTimers();
          releaseAll();
        }
        expect(await statuses).toEqual([200, 200]);
      });
    });

    it('T02-19: a failure gives its place back', async () => {
      const id = await addSource('slots-failing', emlOf('text/plain', 'x'));
      store.failing = true;
      const failed: number[] = [];
      await captureOutput(async () => {
        for (let i = 0; i < 3; i += 1) {
          failed.push((await get(`/${id}/source`)).status);
        }
      });
      expect(failed).toEqual([503, 503, 503]);
      store.failing = false;
      expect((await get(`/${id}/source`)).status).toBe(200);
    });

    it('reads the store after the transaction has ended', async () => {
      const id = await addSource('no-transaction', emlOf('text/plain', 'x'));
      const { db } = testApp;
      const transaction = db.transaction.bind(db);
      let [started, open] = [0, 0];
      const spy = vi.spyOn(db, 'transaction').mockImplementation(async (...args) => {
        started += 1;
        open += 1;
        try {
          return await transaction(...args);
        } finally {
          open -= 1;
        }
      });
      const openDuringGet: number[] = [];
      store.duringGet = () => Promise.resolve(openDuringGet.push(open));
      try {
        expect((await get(`/${id}/source`)).status).toBe(200);
      } finally {
        spy.mockRestore();
      }
      expect(started).toBeGreaterThan(0);
      expect(openDuringGet).toEqual([0]);
    });

    it('404 for a mail without a file', async () => {
      const res = await get(`/${await addMail('no-file', {})}/source`);
      expect(res.status).toBe(404);
      expectSafe((res.body as { code: string }).code === 'NOT_FOUND', 'another code');
    });

    it('T02-14: a mail with only text/plain, and one without any part', async () => {
      await expectSource(
        await addSource('plain', emlOf('text/plain', 'line 1\r\n\r\nline 2\r\n')),
        { blocks: [{ kind: 'text', lines: ['line 1', 'line 2'] }], truncated: false },
      );
      await expectSource(await addSource('empty', Buffer.from('Subject: s\r\n\r\n')), {
        blocks: [],
        truncated: false,
      });
    });

    it('uses the column names of the template of the mail, else the default ones', async () => {
      const renamed = ['ATM ID', 'Step', 'Place'];
      const eml = emlOf('text/html', `<p>Dear</p>${tableOf(HEADER)}${tableOf(renamed)}`);
      const text: EmailSourceBlock = { kind: 'text', lines: ['Dear'] };
      const hidden: EmailSourceBlock = { kind: 'hidden_table', row_count: 1 };
      await expectSource(await addSource('default-columns', eml), {
        blocks: [text, { kind: 'table', rows: [HEADER] }, hidden],
        truncated: false,
      });
      await expectSource(
        await addSource('renamed-columns', eml, { template_id: templates.renamed }),
        { blocks: [text, hidden, { kind: 'table', rows: [renamed] }], truncated: false },
      );
    });

    it('T02-10: truncated when the file or the text is too long', async () => {
      const longFile = Buffer.concat([
        emlOf('multipart/mixed; boundary=b', '--b\r\nContent-Type: text/html\r\n\r\n<p>x</p>\r\n'),
        Buffer.from('--b\r\nContent-Disposition: attachment\r\n\r\n'),
        Buffer.alloc(5_000_000, `${'A'.repeat(76)}\r\n`),
      ]);
      await expectSource(await addSource('long-file', longFile), {
        blocks: [{ kind: 'text', lines: ['x'] }],
        truncated: true,
      });
      const longText = await addSource('long-text', emlOf('text/plain', 'word '.repeat(50_000)));
      expect((await read<EmailSourceDto>(`/${longText}/source`)).truncated).toBe(true);
    });

    it('T02-10: a table is hidden when the end of its first row is past the limit of the file', async () => {
      const start = emlOf(
        'multipart/mixed; boundary=b',
        '--b\r\nContent-Disposition: attachment\r\n\r\n',
      );
      const html = Buffer.from(
        '\r\n--b\r\nContent-Type: text/html\r\n\r\n<table><tr><td>List Events</td>',
      );
      const attachment = Buffer.alloc(
        5_000_000 - start.byteLength - html.byteLength,
        `${'A'.repeat(76)}\r\n`,
      );
      const rest = Buffer.from('<td>AMT</td></tr><tr><td>1</td><td>2</td></tr></table>');
      const id = await addSource('cut-row', Buffer.concat([start, attachment, html, rest]));
      await expectSource(id, { blocks: [{ kind: 'hidden_table', row_count: 1 }], truncated: true });
    });
  });

  it('T02-13: a page of 50 mails needs as many statements as a page of one', async () => {
    const { db } = testApp;
    const station = await insertTestStation(db, { name: 'Mail station' });
    const devices = await db
      .insert(equipment)
      .values(
        Array.from({ length: 50 }, (_, i) => ({
          serial_no: `SN-BULK-${i}`,
          equipment_type: 'I60XL',
          customer_id: customers[i % 2]!.id,
          station_id: station.id,
        })),
      )
      .returning({ id: equipment.id });
    await awaitSensitiveDb(
      'insert 50 mails',
      db.insert(emailMessages).values(
        devices.map(({ id }, i) => ({
          gmail_message_id: `file:bulk-${i}.eml`,
          sender: '',
          subject: 'Bulk test',
          received_at: AT,
          state: 'DA_PHAN_TICH' as const,
          customer_id: customers[i % 2]!.id,
          equipment_id: id,
        })),
      ),
    );
    const statementsFor = async (size: number) => {
      const traces = await capturePerTxSql(db, async () => {
        const { items } = await read<Page<EmailListItemDto>>(`?q=bulk&page_size=${size}`);
        expect(items.filter((item) => item.equipment && item.customer).length).toBe(size);
      });
      return traces.reduce((count, { queries }) => count + queries.length, 0);
    };
    const forOne = await statementsFor(1);
    expect(forOne).toBeGreaterThan(0);
    expect(await statementsFor(50)).toBe(forOne);
  });
});
