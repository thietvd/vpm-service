import { isDeepStrictEqual } from 'node:util';
import type { TestingModule } from '@nestjs/testing';
import type { EmailDetailDto, ParsedEmailV1 } from '@vpm/shared';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { tmsTemplateDefinition } from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { ApiError } from '../../src/common/errors.js';
import { ENV, type Env } from '../../src/config/env.js';
import { ScopeService } from '../../src/modules/m1-platform/core/scope.service.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailQueryService } from '../../src/modules/m5-tickets/email/email-query.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { emailMessages } from '../../src/modules/m5-tickets/email/schema.js';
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

type Viewer = 'a' | 'b' | 'all';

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
    mails = await insertVisibilityMails(db);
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
              isShown ? parsed : { ...parsed, enrich: null, warning_flags: [] },
            ),
            'the parsed content is different',
          );
          expectSafe(text.includes(DIRECTORY.name) === isShown, 'the contact is not as expected');
        }
        const { mail } = await read('all', id);
        expectSafe(isDeepStrictEqual(mail.parsed, parsed), '"all stations" must see everything');
      } finally {
        if (movedTo) {
          await moveDevice(device, device);
        }
      }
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
    const statusOf = async () => {
      try {
        await service.detailInTx(id, scope, db);
        return 'shown';
      } catch (err) {
        return err instanceof ApiError
          ? [err.status, err.code, err.message].join(' ')
          : 'another error';
      }
    };
    expect(await statusOf()).toBe('shown');

    const requireVisible = service.requireVisible.bind(service);
    const spy = vi.spyOn(service, 'requireVisible').mockImplementation(async (...args) => {
      const mail = await requireVisible(...args);
      await moveDevice('A1', 'B');
      return mail;
    });
    try {
      expect(await statusOf()).toBe('404 NOT_FOUND Email not found');
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      await moveDevice('A1', 'A1');
    }
  });

  describe('T02-18: a money table through the real analysis', () => {
    let moduleRef: TestingModule;

    beforeAll(async () => {
      const { app, db } = testApp;
      const queue = new MemoryQueue(db);
      moduleRef = await createEmailModule(db, app.get<Env>(ENV), {
        store: () => store,
        queue: () => queue,
      });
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
    });

    afterAll(async () => {
      await moduleRef.close();
    });

    const eventsOf = (title: string, cell: string) =>
      `<table><tr>${title}</tr><tr><td>${cell}</td></tr></table>`;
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
    ])('%s', async (name, opts, events) => {
      const { emailId } = await awaitSensitiveDb(
        'ingest a mail',
        moduleRef.get(EmailIngestService).ingest(tmsMailOf(`money ${name}`, opts)),
      );
      await awaitSensitiveDb('process a mail', moduleRef.get(EmailProcessService).process(emailId));
      const { mail, text } = await read('all', emailId);
      expect([mail.parsed?.has_field_table, mail.parsed?.events.length]).toEqual([true, events]);
      expectSafe(!text.includes(MONEY_MARKER), 'the money is in the answer');
    });
  });
});
