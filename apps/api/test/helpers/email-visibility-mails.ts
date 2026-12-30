import { eq, sql } from 'drizzle-orm';
import type { Db, DbHandle } from '../../src/db/client.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import {
  emailMessages,
  type EmailManualEditV1,
} from '../../src/modules/m5-tickets/email/schema.js';
import { insertTestCustomer, insertTestStation } from './rbac.js';
import { awaitSensitiveDb } from './sensitive-db.js';

const AT = new Date('2026-12-05T01:00:00.000Z');
export const NOTHING_CORRECTED: EmailManualEditV1 = {
  v: 1,
  reference_no: null,
  fault_start_time: null,
  fault_description: null,
  tower: null,
  contact_name: null,
  contact_phone: null,
};

export type DeviceName = 'A1' | 'B';
interface MailSpec {
  /** D: analysed. H: waits in the manual queue. B: refused by a person. */
  state: 'D' | 'H' | 'B';
  device?: DeviceName;
  manual?: DeviceName;
  head?: number;
}

/** Station A has the child A1; B stands alone. Numbers are used instead of ids. */
const MAILS: Record<number, MailSpec> = {
  1: { state: 'D', device: 'A1', head: 1 },
  2: { state: 'D', device: 'B', head: 2 },
  3: { state: 'H' },
  4: { state: 'D', head: 2 },
  5: { state: 'H', device: 'B', manual: 'A1', head: 5 },
  6: { state: 'H', device: 'A1', manual: 'B', head: 6 },
  7: { state: 'H', manual: 'A1', head: 7 },
  8: { state: 'D', head: 7 },
  9: { state: 'D', device: 'A1', head: 2 },
  // The first assignment has a device of A1 and one of B chosen by hand.
  10: { state: 'D', head: 6 },
  // Processed again and matched to B, so the device chosen by hand no longer counts.
  11: { state: 'D', device: 'B', manual: 'A1', head: 11 },
  12: { state: 'D', head: 11 },
  13: { state: 'B', manual: 'B' },
};
const STATES = {
  D: { state: 'DA_PHAN_TICH' },
  H: { state: 'HANG_DOI_TAY', reason: 'KHONG_TIM_THAY_THIET_BI' },
  B: {
    state: 'BO_QUA',
    reason: 'TU_CHOI_THU_CONG',
    ignored_at: AT,
    ignored_note: 'Test note',
  },
} as const;

export const VISIBILITY_MAIL_NUMBERS = Object.keys(MAILS).map(Number);

export interface VisibilityMails {
  stations: { A: number; A1: number; B: number };
  devices: Record<DeviceName, number>;
  /** Id of each mail, by its number. */
  mailIds: Map<number, number>;
}

/** The 13 mails of T01-11 and T02-01. `emlPathOf` gives the stored file of a mail, by its number. */
export async function insertVisibilityMails(
  db: Db,
  owner: DbHandle,
  emlPathOf: (number: number, sourceId: string, receivedAt: Date) => string | null = () => null,
): Promise<VisibilityMails> {
  const a = await insertTestStation(db, { name: 'Mail A' });
  const a1 = await insertTestStation(db, { name: 'Mail A1', parent_id: a.id });
  const b = await insertTestStation(db, { name: 'Mail B' });
  const customer = await insertTestCustomer(db, { name: 'Mail Bank' });
  const addDevice = async (serial_no: string, station_id: number) => {
    const [row] = await db
      .insert(equipment)
      .values({ serial_no, equipment_type: 'I60XL', customer_id: customer.id, station_id })
      .returning({ id: equipment.id });
    return row!.id;
  };
  // Far from the ids of the stations and mails, so a device id used as one of them cannot pass.
  await owner.db.execute(sql`SELECT setval(pg_get_serial_sequence('equipment', 'id'), 1000)`);
  const devices = {
    A1: await addDevice('SN-MAIL-A1', a1.id),
    B: await addDevice('SN-MAIL-B', b.id),
  };

  const mailIds = new Map<number, number>();
  for (const [number, spec] of Object.entries(MAILS)) {
    const sourceId = `file:visible-${number}.eml`;
    const [row] = await awaitSensitiveDb(
      'insert a mail',
      db
        .insert(emailMessages)
        .values({
          gmail_message_id: sourceId,
          sender: '',
          subject: 'Test alert',
          received_at: AT,
          eml_path: emlPathOf(Number(number), sourceId, AT),
          ...STATES[spec.state],
          equipment_id: spec.device ? devices[spec.device] : null,
          ...(spec.manual && {
            manual_equipment_id: devices[spec.manual],
            manual_edit: NOTHING_CORRECTED,
            manual_edited_at: AT,
          }),
        })
        .returning({ id: emailMessages.id }),
    );
    mailIds.set(Number(number), row!.id);
  }
  for (const [number, { head }] of Object.entries(MAILS)) {
    if (head !== undefined) {
      await awaitSensitiveDb(
        'set the first assignment of a mail',
        db
          .update(emailMessages)
          .set({ head_email_id: mailIds.get(head)! })
          .where(eq(emailMessages.id, mailIds.get(Number(number))!)),
      );
    }
  }
  return { stations: { A: a.id, A1: a1.id, B: b.id }, devices, mailIds };
}
