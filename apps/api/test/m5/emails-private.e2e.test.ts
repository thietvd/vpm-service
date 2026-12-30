import { isDeepStrictEqual } from 'node:util';
import type { TestingModule } from '@nestjs/testing';
import type { EmailDetailDto, ParsedEmailV1 } from '@vpm/shared';
import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { tmsTemplateDefinition } from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import { ApiError } from '../../src/common/errors.js';
import { Slots } from '../../src/common/slots.js';
import { ENV, type Env } from '../../src/config/env.js';
import { ScopeService } from '../../src/modules/m1-platform/core/scope.service.js';
import { rolePermissions, roles } from '../../src/modules/m1-platform/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailQueryService } from '../../src/modules/m5-tickets/email/email-query.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { emailMessages, emailTemplates } from '../../src/modules/m5-tickets/email/schema.js';
import { emlKeyOf } from '../../src/storage/eml-store.js';
import { captureOutput, unexpectedLogLines } from '../helpers/email-log.js';
import { captureEmailState, expectEmailStateChanges } from '../helpers/email-state.js';
import {
  createEmailModule,
  MemoryQueue,
  tmsMailOf,
  type TmsMailOptions,
} from '../helpers/email-pipeline.js';
import {
  insertVisibilityMails,
  NOTHING_CORRECTED,
  type DeviceName,
  type VisibilityMails,
} from '../helpers/email-visibility-mails.js';
import { MemoryEmlStore } from '../helpers/memory-eml-store.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { awaitSensitiveRequest } from '../helpers/writer-verification.js';

type Viewer = 'a' | 'b' | 'none' | 'all';

const AT = new Date('2026-12-05T01:00:00.000Z');
/** Made-up markers. None of them may be in an answer to someone who may not see it. */
const DIRECTORY = { source: 'DANH_BA', name: 'Directory-Marker', phone: '0900000111' } as const;
const CHOSEN = { contact_name: 'Chosen-Marker', contact_phone: '0900000222' };
const MONEY_MARKER = '987654321';
const MONEY = `<table><tr><td>DENOM</td><td>AMT</td></tr><tr><td>${MONEY_MARKER}</td><td>9</td></tr></table>`;

describe('What the detail of a mail does not show (#229)', { timeout: 60_000 }, () => {
  const store = new MemoryEmlStore();
  const viewers = new Map<Viewer, LoggedInTestUser>();
  let testApp: TestApp;
  let mails: VisibilityMails;
  let serial = 0;

  beforeAll(async () => {
    testApp = await createTestApp({ emlStore: store });
    const { db } = testApp;
    mails = await insertVisibilityMails(db, testApp.owner!);
    const { A, B } = mails.stations;
    const addViewer = async (
      name: Viewer,
      scope: { all_stations?: boolean; stationIds?: number[] },
    ) => {
      viewers.set(
        name,
        await createAndLoginUser(db, testApp.app.getHttpServer(), {
          username: `private.${name}`,
          roleCodes: ['COORD'],
          ...scope,
        }),
      );
    };
    await addViewer('a', { stationIds: [A] });
    await addViewer('b', { stationIds: [B] });
    await addViewer('none', { stationIds: [] });
    await addViewer('all', { all_stations: true });
  });

  afterAll(async () => {
    await testApp.close();
  });

  const get = (viewer: Viewer, id: number) =>
    awaitSensitiveRequest(
      'GET a mail',
      request(testApp.app.getHttpServer())
        .get(`/api/v1/emails/${id}`)
        .set('Cookie', viewers.get(viewer)!.cookie),
    );
  const read = async (viewer: Viewer, id: number) => {
    const res = await get(viewer, id);
    expect(res.status).toBe(200);
    return { mail: res.body as EmailDetailDto, text: res.text };
  };
  const addMail = async (values: Partial<typeof emailMessages.$inferInsert>) => {
    serial += 1;
    const [row] = await awaitSensitiveDb(
      'insert a mail',
      testApp.db
        .insert(emailMessages)
        .values({
          gmail_message_id: `file:private-${serial}.eml`,
          sender: '',
          subject: 'Private test',
          received_at: AT,
          ...values,
        })
        .returning({ id: emailMessages.id }),
    );
    return row!.id;
  };
  const moveDevice = (device: DeviceName, station: DeviceName) =>
    testApp.db
      .update(equipment)
      .set({ station_id: mails.stations[station] })
      .where(eq(equipment.id, mails.devices[device]));

  describe('T02-16: what was looked up about a device of another station', () => {
    /** Only the parts that depend on the device. */
    const parsedFor = (device: DeviceName, station: DeviceName) =>
      ({
        v: 1,
        terminal_no: '00900001',
        // Tells that the device was no longer in use at its station.
        match: { result: 'KHONG_CON_SU_DUNG', no_type: 2, reason: null },
        enrich: {
          equipment_id: mails.devices[device],
          station_id: mails.stations[station],
          branch_id: null,
          equipment_type: 'I60XL',
          equipment_line: null,
          sla_level_id: null,
          contact: DIRECTORY,
        },
        warning_flags: ['THIEU_MUC_SLA'],
      }) as unknown as ParsedEmailV1;

    interface Case {
      name: string;
      /** The device that was looked up, and its station at that time. */
      device: DeviceName;
      station: DeviceName;
      chosen?: DeviceName;
      /** The station of the device now, when it has moved. */
      movedTo?: DeviceName;
      sees: Viewer[];
      seesLookup: Viewer[];
    }
    it.each<Case>([
      { name: 'the device of the mail', device: 'B', station: 'B', sees: ['b'], seesLookup: ['b'] },
      {
        name: 'a person chose a device of A for a mail of B',
        device: 'B',
        station: 'B',
        chosen: 'A1',
        sees: ['a'],
        seesLookup: [],
      },
      {
        name: 'the device moved from A to B',
        device: 'A1',
        station: 'A1',
        movedTo: 'B',
        sees: ['b'],
        seesLookup: [],
      },
      {
        name: 'the device moved from B to A',
        device: 'B',
        station: 'B',
        movedTo: 'A1',
        sees: ['a'],
        seesLookup: [],
      },
      {
        name: 'the device moved to B after a person chose one of A',
        device: 'B',
        station: 'A1',
        chosen: 'A1',
        sees: ['a'],
        seesLookup: [],
      },
    ])('$name', async ({ device, station, chosen, movedTo, sees, seesLookup }) => {
      const parsed = parsedFor(device, station);
      const id = await addMail({
        state: chosen ? 'HANG_DOI_TAY' : 'DA_PHAN_TICH',
        reason: chosen ? 'KHONG_TIM_THAY_THIET_BI' : null,
        equipment_id: mails.devices[device],
        parsed,
        ...(chosen && {
          manual_equipment_id: mails.devices[chosen],
          manual_edit: NOTHING_CORRECTED,
          manual_edited_at: AT,
        }),
      });
      if (movedTo) {
        await moveDevice(device, movedTo);
      }
      try {
        for (const viewer of ['a', 'b'] as const) {
          if (!sees.includes(viewer)) {
            expect((await get(viewer, id)).status).toBe(404);
            continue;
          }
          const { mail, text } = await read(viewer, id);
          const isShown = seesLookup.includes(viewer);
          expectSafe(
            isDeepStrictEqual(
              mail.parsed,
              isShown ? parsed : { ...parsed, match: null, enrich: null, warning_flags: [] },
            ),
            'the parsed content is different',
          );
          expectSafe(text.includes(DIRECTORY.name) === isShown, 'the contact is not as expected');
          expectSafe(
            text.includes('KHONG_CON_SU_DUNG') === isShown,
            'the state of the device is not as expected',
          );
        }
        const { mail } = await read('all', id);
        expectSafe(isDeepStrictEqual(mail.parsed, parsed), '"all stations" must see everything');
      } finally {
        if (movedTo) {
          await moveDevice(device, device);
        }
      }
    });

    it('only "all stations" learns the state of a device of another customer', async () => {
      const parsedWith = (result: 'TIM_THAY' | 'KHONG_CON_SU_DUNG') =>
        ({
          v: 1,
          terminal_no: '00900001',
          match: { result, no_type: 2, reason: 'KHAC_KHACH_HANG' },
          enrich: null,
          warning_flags: [],
        }) as unknown as ParsedEmailV1;
      const [inUse, notInUse] = [parsedWith('TIM_THAY'), parsedWith('KHONG_CON_SU_DUNG')];
      const id = await addMail({
        state: 'HANG_DOI_TAY',
        reason: 'KHAC_KHACH_HANG',
        parsed: inUse,
      });
      const readAll = async () => ({
        a: await read('a', id),
        none: await read('none', id),
        all: await read('all', id),
      });

      const before = await readAll();
      await awaitSensitiveDb(
        'change the state of the device',
        testApp.db.update(emailMessages).set({ parsed: notInUse }).where(eq(emailMessages.id, id)),
      );
      const after = await readAll();

      for (const viewer of ['a', 'none'] as const) {
        expectSafe(before[viewer].text === after[viewer].text, 'the two answers differ');
        const { reason, parsed } = after[viewer].mail;
        expect(reason).toBe('KHAC_KHACH_HANG');
        expectSafe(
          isDeepStrictEqual(parsed, { ...notInUse, match: null }),
          'only the result of the lookup may be missing',
        );
      }
      expectSafe(
        isDeepStrictEqual([before.all.mail.parsed, after.all.mail.parsed], [inUse, notInUse]),
        '"all stations" must see everything',
      );
    });
  });

  it('T02-15: the contact entered for a hidden device is hidden as well', async () => {
    // Matched B by itself after a person had chosen A1 and entered a contact.
    const id = await addMail({
      state: 'DA_PHAN_TICH',
      equipment_id: mails.devices.B,
      manual_equipment_id: mails.devices.A1,
      manual_edit: { ...NOTHING_CORRECTED, fault_description: 'Corrected text', ...CHOSEN },
      manual_edited_at: AT,
    });
    const contactOf = ({ manual }: EmailDetailDto) =>
      manual && { contact_name: manual.contact_name, contact_phone: manual.contact_phone };

    const hidden = await read('b', id);
    expectSafe(
      isDeepStrictEqual(contactOf(hidden.mail), { contact_name: null, contact_phone: null }),
      'the contact is not null',
    );
    expectSafe(
      Object.values(CHOSEN).every((marker) => !hidden.text.includes(marker)),
      'the contact is somewhere in the answer',
    );
    expectSafe(hidden.mail.manual?.equipment_hidden === true, 'the device must be marked hidden');
    expectSafe(hidden.mail.manual?.fault_description === 'Corrected text', 'another field is gone');

    const shown = await read('all', id);
    expectSafe(isDeepStrictEqual(contactOf(shown.mail), CHOSEN), 'the contact is missing');
  });

  it('T02-17: 404 when the device leaves the scope between two reads', async () => {
    const { app, db } = testApp;
    const service = app.get(EmailQueryService, { strict: false });
    const scope = await app.get(ScopeService, { strict: false }).forUser(viewers.get('a')!.id, db);
    const id = await addMail({ state: 'DA_PHAN_TICH', equipment_id: mails.devices.A1 });
    // The error itself is never printed, because it may hold a query with the mail.
    const outcomeOf = async () => {
      try {
        await service.detailInTx(id, scope, db);
        return 'shown';
      } catch (err) {
        return err instanceof ApiError &&
          err.status === 404 &&
          err.code === 'NOT_FOUND' &&
          err.message === 'Email not found'
          ? 'not found'
          : 'another error';
      }
    };
    expect(await outcomeOf()).toBe('shown');

    const requireVisible = service.requireVisible.bind(service);
    const spy = vi.spyOn(service, 'requireVisible').mockImplementation(async (...args) => {
      const mail = await requireVisible(...args);
      await moveDevice('A1', 'B');
      return mail;
    });
    try {
      expect(await outcomeOf()).toBe('not found');
      expect(spy.mock.calls.length).toBe(1);
    } finally {
      spy.mockRestore();
      await moveDevice('A1', 'A1');
    }
  });

  describe('T02-19: GET /emails/{id}/source checks the rights after the wait', () => {
    const addSource = async (label: string) => {
      const sourceId = `file:private-${label}-${serial + 1}.eml`;
      const key = emlKeyOf(sourceId, AT);
      store.stored.set(key, Buffer.from('Content-Type: text/plain\r\n\r\nx'));
      const id = await addMail({
        gmail_message_id: sourceId,
        state: 'DA_PHAN_TICH',
        equipment_id: mails.devices.A1,
        eml_path: key,
      });
      return { id, key };
    };
    const sourceStatus = async (viewer: Viewer, id: number) =>
      (
        await awaitSensitiveRequest(
          'GET a source',
          request(testApp.app.getHttpServer())
            .get(`/api/v1/emails/${id}/source`)
            .set('Cookie', viewers.get(viewer)!.cookie),
        )
      ).status;
    const loseThePermission = async () => {
      const [role] = await testApp.db.select().from(roles).where(eq(roles.code, 'COORD'));
      const removed = await testApp.db
        .delete(rolePermissions)
        .where(
          and(
            eq(rolePermissions.role_id, role!.id),
            eq(rolePermissions.permission, 'email.handle'),
          ),
        )
        .returning();
      return () => testApp.db.insert(rolePermissions).values(removed);
    };
    const leaveTheStation = async () => {
      await moveDevice('A1', 'B');
      return () => moveDevice('A1', 'A1');
    };

    it.each([
      ['404 when the device left the station', leaveTheStation, 404],
      ['403 when the permission is gone', loseThePermission, 403],
    ])('%s', async (_name, change, status) => {
      const [first, waiting] = [await addSource('first'), await addSource('waiting')];
      const { promise: released, resolve: release } = createDeferred<void>();
      const calls = vi.spyOn(Slots.prototype, 'run');
      const gets = vi.spyOn(store, 'get');
      const wasRead = (key: string) => gets.mock.calls.filter(([read]) => read === key).length;
      store.duringGet = () => released;
      let undo: (() => PromiseLike<unknown>) | undefined;
      try {
        const running = Promise.all([sourceStatus('all', first.id), sourceStatus('all', first.id)]);
        await vi.waitFor(() => expect(wasRead(first.key)).toBe(2), { timeout: 10_000 });
        const answer = sourceStatus('a', waiting.id);
        await vi.waitFor(() => expect(calls.mock.calls.length).toBe(3), { timeout: 10_000 });
        undo = await change();
        release();
        expect(await answer).toBe(status);
        expect(wasRead(waiting.key)).toBe(0);
        expect(await running).toEqual([200, 200]);

        await undo();
        undo = undefined;
        expect(await sourceStatus('a', waiting.id)).toBe(200);
      } finally {
        release();
        store.duringGet = null;
        calls.mockRestore();
        gets.mockRestore();
        await undo?.();
      }
    });
  });

  it('T316-08: refuses GET /emails/:id/source when eml_path belongs to another mail outside scope', async () => {
    const marker = 'STATION_A_SECRET_CONTENT_31608';
    const sourceIdA = 'file:t316-08-a.eml';
    const keyA = emlKeyOf(sourceIdA, AT);
    store.stored.set(keyA, Buffer.from(`Content-Type: text/plain\r\n\r\n${marker}`));
    const idA = await addMail({
      gmail_message_id: sourceIdA,
      state: 'DA_PHAN_TICH',
      equipment_id: mails.devices.A1,
      eml_path: keyA,
    });
    const idB = await addMail({
      gmail_message_id: 'file:t316-08-b.eml',
      state: 'DA_PHAN_TICH',
      equipment_id: mails.devices.B,
      eml_path: keyA,
    });

    const beforeB = await captureEmailState({ db: testApp.db, store, logs: () => '' });
    let resB: Awaited<ReturnType<typeof get>> | undefined;
    const outputB = await captureOutput(async () => {
      resB = await awaitSensitiveRequest(
        'GET source of B',
        request(testApp.app.getHttpServer())
          .get(`/api/v1/emails/${idB}/source`)
          .set('Cookie', viewers.get('b')!.cookie),
      );
    });
    const afterB = await captureEmailState({ db: testApp.db, store, logs: () => outputB });
    expect(resB?.status).toBe(503);
    expectSafe(
      isDeepStrictEqual(resB?.body, {
        code: 'EMAIL_SOURCE_UNAVAILABLE',
        message: 'Email source is not available',
      }),
      'T316-08: must return fixed 503 EMAIL_SOURCE_UNAVAILABLE',
    );
    expectSafe(!resB!.text.includes(marker), 'T316-08: response must not leak content of A');
    expectSafe(unexpectedLogLines(outputB) === 0, 'T316-08: unexpected log line on B');
    expectEmailStateChanges(
      beforeB,
      afterB,
      {
        storeOps: { gets: 0 },
        logs: [
          `[EmailQueryService] Email source not available (email_message.id=${idB}, code=EMAIL_SOURCE_UNAVAILABLE)`,
        ],
      },
      'T316-08 (B)',
    );

    // A itself still reads its own file normally, even while B points to the same key.
    const beforeA = await captureEmailState({ db: testApp.db, store, logs: () => '' });
    let resA: Awaited<ReturnType<typeof get>> | undefined;
    const outputA = await captureOutput(async () => {
      resA = await awaitSensitiveRequest(
        'GET source of A',
        request(testApp.app.getHttpServer())
          .get(`/api/v1/emails/${idA}/source`)
          .set('Cookie', viewers.get('a')!.cookie),
      );
    });
    const afterA = await captureEmailState({ db: testApp.db, store, logs: () => outputA });
    expect(resA?.status).toBe(200);
    expectSafe(
      isDeepStrictEqual(resA?.body, {
        blocks: [{ kind: 'text', lines: [marker] }],
        truncated: false,
      }),
      'T316-08: owner A must still read its own file',
    );
    expectSafe(unexpectedLogLines(outputA) === 0, 'T316-08: unexpected log line on A');
    expectEmailStateChanges(
      beforeA,
      afterA,
      {
        storeOps: { gets: 1 },
        logs: [],
      },
      'T316-08 (A)',
    );
  });

  describe('T02-18: a money table through the real analysis', () => {
    let moduleRef: TestingModule;
    let templateId: number;

    beforeAll(async () => {
      const { app, db } = testApp;
      const queue = new MemoryQueue(db);
      moduleRef = await createEmailModule(
        db,
        app.get<Env>(ENV),
        {
          store: () => store,
          queue: () => queue,
        },
        testApp.owner,
      );
      const customer = await insertTestCustomer(db, { name: 'Money Bank' });
      const templates = moduleRef.get(EmailTemplateService);
      const system = { userId: null, source: 'SYSTEM' } as const;
      const { id } = await awaitSensitiveDb(
        'create a template',
        templates.create(system, {
          customerId: customer.id,
          code: 'tms',
          name: 'Template',
          definition: tmsTemplateDefinition(),
        }),
      );
      await templates.setMode(system, id, 'CHAY_THU');
      templateId = id;
    });

    afterAll(async () => {
      await moduleRef.close();
    });

    /** Sends the mail through the analysis; neither the detail nor the source may show the money. */
    const analysed = async (name: string, opts: TmsMailOptions) => {
      const { emailId } = await awaitSensitiveDb(
        'ingest a mail',
        moduleRef.get(EmailIngestService).ingest(tmsMailOf(`money ${name}`, opts)),
      );
      await awaitSensitiveDb('process a mail', moduleRef.get(EmailProcessService).process(emailId));
      const { mail, text } = await read('all', emailId);
      expectSafe(!text.includes(MONEY_MARKER), 'the money is in the detail');
      const source = await awaitSensitiveRequest(
        'GET a source',
        request(testApp.app.getHttpServer())
          .get(`/api/v1/emails/${emailId}/source`)
          .set('Cookie', viewers.get('all')!.cookie),
      );
      expect(source.status).toBe(200);
      expectSafe(!source.text.includes(MONEY_MARKER), 'the money is in the source');
      expectSafe(mail.parsed !== null, 'the mail was not analysed');
      return mail.parsed!;
    };

    const eventsOf = (title: string, cell: string) =>
      `<table><tr>${title}</tr><tr><td>${cell}</td></tr></table>`;
    const MONEY_ROW = `<tr><td>${MONEY_MARKER}</td></tr>`;
    it.each<[string, TmsMailOptions, number]>([
      ['nested in Problem', { problem: `Card reader${MONEY}` }, 0],
      ['nested in Contact', { contacts: [`N/A - N/A - N/A${MONEY}`] }, 0],
      [
        'nested in the table of events',
        { after: eventsOf('<td>List Events</td>', `Event 1${MONEY}`) },
        1,
      ],
      [
        'called "List Events" with another column',
        { after: eventsOf('<td>List Events</td><td>AMT</td>', MONEY_MARKER) },
        0,
      ],
      [
        'called "List Events" in a table that is not shown',
        {
          after: `<template>${eventsOf('<td>List Events</td>', MONEY_MARKER)}</template>`,
        },
        0,
      ],
      [
        'called "List Events" in a row that is not shown',
        {
          after: `<table><template><tr><td>List Events</td></tr></template>${MONEY_ROW}</table>`,
        },
        0,
      ],
      [
        'called "List Events" in a cell that is not shown',
        { after: eventsOf('<noscript><td>List Events</td></noscript>', MONEY_MARKER) },
        0,
      ],
      [
        'called "List Events" in a text that is not shown',
        { after: eventsOf('<td><template>List Events</template></td>', MONEY_MARKER) },
        0,
      ],
    ])('%s', async (name, opts, events) => {
      const parsed = await analysed(name, opts);
      expect([parsed.has_field_table, parsed.events.length]).toEqual([true, events]);
    });

    // A reader sees two lines where the tag is, so none of these is the name of a known column.
    const MONEY_CELL = { problem: MONEY_MARKER };
    it.each<[string, TmsMailOptions, boolean]>([
      ['<hr>', { after: eventsOf('<td>Li<hr>st Events</td>', MONEY_MARKER) }, true],
      [
        '<section>',
        { after: eventsOf('<td>Li<section>st Events</section></td>', MONEY_MARKER) },
        true,
      ],
      ['<div>', { after: eventsOf('<td>Li<div>st Events</div></td>', MONEY_MARKER) }, true],
      ['<hr> in a column', { ...MONEY_CELL, addressColumn: 'Addr<hr>ess' }, false],
      ['<li> in a column', { ...MONEY_CELL, addressColumn: 'Addr<li>ess</li>' }, false],
      [
        'a row in the first row',
        {
          after: eventsOf('<td>List Events</td><div><tr><td>AMT</td></tr></div>', MONEY_MARKER),
        },
        true,
      ],
    ])('a header that only looks known without %s', async (name, opts, hasFieldTable) => {
      const parsed = await analysed(`header ${name}`, opts);
      expect([parsed.has_field_table, parsed.events.length]).toEqual([hasFieldTable, 0]);
    });

    it('a header in <p> is still known', async () => {
      const parsed = await analysed('header in p', {
        addressColumn: '<p>Address</p>',
        after: eventsOf('<td><p>List Events</p></td>', 'Event 1'),
      });
      expect([parsed.has_field_table, parsed.events.length]).toEqual([true, 1]);
    });

    // The schema refuses such a template now, so it is written as an older version could have stored it.
    it('a stored template with two columns that differ only by their spaces', async () => {
      const { fields } = tmsTemplateDefinition();
      const saveAddress = (address: string) =>
        awaitSensitiveDb(
          'change the stored template',
          testApp.db
            .update(emailTemplates)
            .set({ fields: { ...fields, address: { ...fields.address, column: address } } })
            .where(eq(emailTemplates.id, templateId)),
        );
      try {
        await saveAddress(fields.atm_name.column.replace(' ', '  '));
        const parsed = await analysed('two equal columns', {
          ...MONEY_CELL,
          addressColumn: 'DENOM',
        });
        expect([parsed.has_field_table, parsed.events.length]).toEqual([false, 0]);
      } finally {
        await saveAddress(fields.address.column);
      }
    });

    const htmlMail = (html: string): TmsMailOptions => ({
      body: ['Content-Type: text/html; charset=utf-8', '', html],
    });
    it.each([
      ['starts with a table', `<table><tr><td>X phân loại ${MONEY_MARKER}</td></tr></table>`],
      [
        'has a cell after "Dear"',
        `<table><tr><td>Dear all</td><td>X phân loại ${MONEY_MARKER}</td></tr></table>`,
      ],
      ['does not close its cells', `<table><tr><td>Note<td>${MONEY_MARKER}<tr><td>9</table>`],
    ])('no intro from a mail that %s', async (name, html) => {
      const parsed = await analysed(name, htmlMail(html));
      expectSafe(
        [parsed.intro_text, parsed.intro_fault_name, parsed.fault_name].every((t) => t === '') &&
          parsed.fault_category === null,
        'something was read from the table',
      );
    });

    it.each([
      [
        'in a layout table',
        `<table><tr><td>Dear all</td></tr><tr><td>Máy đang lỗi Card Reader</td></tr></table>`,
      ],
      ['right before a table', `<p>Dear all</p>Máy đang lỗi Card Reader`],
    ])('keeps an intro %s', async (name, html) => {
      const { intro_text, intro_fault_name, fault_name } = await analysed(
        `intro ${name}`,
        htmlMail(html + MONEY),
      );
      expectSafe(intro_text === 'Máy đang lỗi Card Reader', 'the intro is different');
      expectSafe(
        intro_fault_name === 'Card Reader' && fault_name === 'Card Reader',
        'the name of the fault is different',
      );
    });
  });
});
