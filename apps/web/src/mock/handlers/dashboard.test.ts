import {
  createHttp,
  getWidget,
  listEmails,
  listTickets,
  login,
  WIDGET_NAMES,
  type TicketQuery,
  type WidgetTarget,
} from '@vpm/api-client';
import { TICKET_STATUSES, TICKET_TYPE, type EmailState, type TicketStatus } from '@vpm/shared';
import { OPEN_STATUSES } from '@vpm/ticket-rules';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEMO_PASSWORD } from '../db/accounts';
import { DEMO_EQUIPMENT } from '../db/seed';
import { getDeadline } from '../db/selectors';
import { mockDb } from '../db/store';
import { server } from '../node';

const http = createHttp({ baseUrl: 'http://localhost/api/v1' });
const FIXED_TIME = new Date('2026-12-14T15:00:00+07:00');

async function signInAs(username: string): Promise<void> {
  const { user } = await login(http, { username, password: DEMO_PASSWORD });
  http.setCsrfToken(user.csrf_token);
}

async function fetchTargetTotal(target: WidgetTarget): Promise<number> {
  if (target.path === '/hop-thu') {
    const state = target.query['state'];
    const res = await listEmails(http, {
      ...(typeof state === 'string' ? { state: state as EmailState } : {}),
      page_size: 1,
    });
    return res.total;
  }

  const query: TicketQuery = { page_size: 1 };
  const raw = target.query;
  if (raw['status']) {
    query.status = (
      Array.isArray(raw['status']) ? raw['status'] : [raw['status']]
    ) as TicketStatus[];
  }
  if (typeof raw['station_id'] === 'string') {
    query.station_id = Number(raw['station_id']);
  }
  if (typeof raw['equipment_id'] === 'string') {
    query.equipment_id = Number(raw['equipment_id']);
  }
  if (typeof raw['ticket_type'] === 'string') {
    query.ticket_type = Number(raw['ticket_type']) as 1 | 2;
  }
  if (typeof raw['overtime'] === 'string') {
    query.overtime = raw['overtime'] === 'true';
  }
  if (typeof raw['call_in_from'] === 'string') {
    query.call_in_from = raw['call_in_from'];
  }
  if (typeof raw['call_in_to'] === 'string') {
    query.call_in_to = raw['call_in_to'];
  }
  const res = await listTickets(http, query);
  return res.total;
}

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  vi.useRealTimers();
  server.resetHandlers();
  http.setCsrfToken(null);
});

afterAll(() => {
  server.close();
});

describe('MSW dashboard widgets match target list totals and independent seed counts', () => {
  it('matches target totals for all 5 widgets and independently computed counts for dieuphoi.mb', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_TIME);

    await signInAs('dieuphoi.mb');
    const db = mockDb.load();
    const northTickets = db.tickets.filter((t) => t.station_id === 1);
    const northEmails = db.emails.filter((e) => e.station_id === 1);
    const openSet = new Set<string>(OPEN_STATUSES);

    for (const name of WIDGET_NAMES) {
      const widget = await getWidget(http, name);
      expect(widget.name).toBe(name);
      for (const item of widget.items) {
        const targetTotal = await fetchTargetTotal(item.target);
        expect(targetTotal, `widget=${name} key=${item.key}`).toBe(item.count);
      }
    }

    // Independent checks on 'today' (+07:00 boundaries)
    const todayWidget = await getWidget(http, 'today');
    const todayFromMs = Date.parse('2026-12-14T00:00:00+07:00');
    const todayToMs = Date.parse('2026-12-14T23:59:59+07:00');
    const todayNorth = northTickets.filter((t) => {
      const ms = Date.parse(t.call_in_time);
      return ms >= todayFromMs && ms <= todayToMs;
    });
    const expectedTodaySuccess = todayNorth.filter((t) => t.status === 'SUCCESS').length;
    const expectedTodayOpenOnTime = todayNorth.filter(
      (t) => openSet.has(t.status) && !getDeadline(t, FIXED_TIME).is_overtime,
    ).length;
    const expectedTodayOpenOverdue = todayNorth.filter(
      (t) => openSet.has(t.status) && getDeadline(t, FIXED_TIME).is_overtime,
    ).length;

    expect(todayWidget.items.find((i) => i.key === 'SUCCESS')?.count).toBe(expectedTodaySuccess);
    expect(todayWidget.items.find((i) => i.key === 'OPEN_ON_TIME')?.count).toBe(
      expectedTodayOpenOnTime,
    );
    expect(todayWidget.items.find((i) => i.key === 'OPEN_OVERDUE')?.count).toBe(
      expectedTodayOpenOverdue,
    );
    expect(todayWidget.items.find((i) => i.key === 'OPEN_ON_TIME')?.target.query['overtime']).toBe(
      'false',
    );

    // Independent checks on 'todo'
    const todoWidget = await getWidget(http, 'todo');
    const overdueItem = todoWidget.items.find((i) => i.key === 'OVERDUE');
    expect(overdueItem?.count).toBeGreaterThanOrEqual(3);
    expect(overdueItem?.count).toBe(
      northTickets.filter((t) => getDeadline(t, FIXED_TIME).is_overtime).length,
    );

    // Independent checks on 'by_station_status' (every station x status cell including 0)
    const matrixWidget = await getWidget(http, 'by_station_status');
    expect(matrixWidget.items).toHaveLength(TICKET_STATUSES.length);
    for (const status of TICKET_STATUSES) {
      const cell = matrixWidget.items.find((i) => i.key === status);
      expect(cell, `missing by_station_status cell ${status}`).toBeDefined();
      expect(cell?.label).toBe('Trạm Miền Bắc');
      const expectedCount = northTickets.filter((t) => t.status === status).length;
      expect(cell?.count, `wrong count for ${status}`).toBe(expectedCount);
      expect(cell?.target.query['station_id']).toBe('1');
    }

    // Independent checks on 'email_queue' (excludes South emails)
    const emailWidget = await getWidget(http, 'email_queue');
    expect(emailWidget.items.find((i) => i.key === 'HANG_DOI_TAY')?.count).toBe(
      northEmails.filter((e) => e.state === 'HANG_DOI_TAY').length,
    );
    expect(emailWidget.items.find((i) => i.key === 'CHO_XAC_NHAN')?.count).toBe(
      northEmails.filter((e) => e.state === 'CHO_XAC_NHAN').length,
    );
    expect(db.emails.some((e) => e.station_id !== 1)).toBe(true);

    // Independent checks on 'top_faulty_equipment' (only CM, excludes PM on VTM-001)
    const topWidget = await getWidget(http, 'top_faulty_equipment');
    const vtmItem = topWidget.items.find((i) => i.key === String(DEMO_EQUIPMENT.A_VTM));
    expect(vtmItem).toBeDefined();
    expect(vtmItem?.label).toBe('VTM-001');
    const windowFromMs = Date.parse('2026-11-15T00:00:00+07:00');
    const expectedVtmCm = northTickets.filter((t) => {
      const ms = Date.parse(t.call_in_time);
      return (
        t.equipment_id === DEMO_EQUIPMENT.A_VTM &&
        t.ticket_type === TICKET_TYPE.CORRECTIVE &&
        ms >= windowFromMs &&
        ms <= todayToMs
      );
    }).length;
    expect(vtmItem?.count).toBe(expectedVtmCm);
    expect(vtmItem?.target.query['ticket_type']).toBe('1');
  });

  it('admin by_station_status returns all 33 station x status cells including 0-count REJECTED/DISCARD in Central and South', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_TIME);

    await signInAs('admin');
    const db = mockDb.load();
    const matrix = await getWidget(http, 'by_station_status');
    expect(matrix.items).toHaveLength(3 * TICKET_STATUSES.length);

    let zeroCells = 0;
    for (const station of db.stations) {
      for (const status of TICKET_STATUSES) {
        const cell = matrix.items.find(
          (i) => i.key === status && i.target.query['station_id'] === String(station.id),
        );
        expect(cell, `missing cell station=${station.id} status=${status}`).toBeDefined();
        expect(cell?.label).toBe(station.name);
        const expected = db.tickets.filter(
          (t) => t.station_id === station.id && t.status === status,
        ).length;
        expect(cell?.count, `station=${station.id} status=${status}`).toBe(expected);
        const targetTotal = await fetchTargetTotal(cell!.target);
        expect(targetTotal, `target station=${station.id} status=${status}`).toBe(expected);
        if (expected === 0) {
          zeroCells += 1;
        }
      }
    }

    // Explicitly verify Central (2) & South (3) have 0-count REJECTED and DISCARD cells
    expect(zeroCells).toBeGreaterThanOrEqual(4);
    for (const stId of ['2', '3']) {
      for (const st of ['REJECTED', 'DISCARD']) {
        const cell = matrix.items.find(
          (i) => i.key === st && i.target.query['station_id'] === stId,
        );
        expect(cell?.count).toBe(0);
      }
    }
  });
});
