import {
  ApiRequestError,
  createHttp,
  getEmail,
  getMe,
  getTicket,
  listEmails,
  listTickets,
  login,
} from '@vpm/api-client';
import { reset, simulateEmail } from '@vpm/api-client/demo';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_PASSWORD } from '../db/accounts';
import { DEMO_EQUIPMENT } from '../db/seed';
import { mockDb } from '../db/store';
import { server } from '../node';

const http = createHttp({ baseUrl: 'http://localhost/api/v1' });

async function signInAs(username: string): Promise<void> {
  const { user } = await login(http, { username, password: DEMO_PASSWORD });
  http.setCsrfToken(user.csrf_token);
}

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  http.setCsrfToken(null);
});

afterAll(() => {
  server.close();
});

describe('MSW email handlers and simulateEmail / reset', () => {
  it('simulateEmail creates exactly 1 NEW ticket and 1 email with bidirectional link, and reset restores data keeping session', async () => {
    await signInAs('dieuphoi.mb');

    const beforeEmails = await listEmails(http, { page_size: 100 });
    const beforeTickets = await listTickets(http, { page_size: 100 });
    const sim = await simulateEmail(http);

    const email = await getEmail(http, sim.email_id);
    const ticket = await getTicket(http, sim.ticket_id);

    expect(email.state).toBe('DA_TAO_TICKET');
    expect(email.ticket_id).toBe(ticket.id);
    expect(email.ticket_no).toBe(ticket.ticket_no);
    expect(ticket.email_message_id).toBe(email.id);
    expect(ticket.status).toBe('NEW');
    expect(ticket.source).toBe('EMAIL');
    expect(ticket.customer_id).toBe(1);
    expect(ticket.station_id).toBe(1);
    expect(ticket.equipment_id).toBe(DEMO_EQUIPMENT.A_VTM);
    expect(ticket.ticket_type).toBe(1);
    expect(ticket.tower).toBe('LEFT');
    expect(ticket.fault_level).toBe(3);
    expect(ticket.call_in_time).toBe(email.received_at);
    expect(ticket.steps).toHaveLength(1);
    expect(ticket.steps[0]?.source).toBe('SYSTEM');
    expect(ticket.steps[0]?.user_id).toBeNull();

    const afterEmails = await listEmails(http, { page_size: 100 });
    const afterTickets = await listTickets(http, { page_size: 100 });
    expect(afterEmails.total).toBe(beforeEmails.total + 1);
    expect(afterTickets.total).toBe(beforeTickets.total + 1);

    const resetRes = await reset(http);
    expect(resetRes.user.username).toBe('dieuphoi.mb');

    const me = await getMe(http);
    expect(me.username).toBe('dieuphoi.mb');

    const restoredEmails = await listEmails(http, { page_size: 100 });
    const restoredTickets = await listTickets(http, { page_size: 100 });
    expect(restoredEmails.total).toBe(beforeEmails.total);
    expect(restoredTickets.total).toBe(beforeTickets.total);
  });

  it('rejects simulateEmail with 404 when COORD only has South station scope and leaves db untouched', async () => {
    const db = mockDb.load();
    const southCoordId = 901;
    db.users.push({
      id: southCoordId,
      username: 'dieuphoi.mn',
      full_name: 'Điều phối viên Miền Nam',
      email: 'dieuphoi.mn@example.com',
      phone: '09xx xxx 190',
      locale: 'vi',
      must_change_password: false,
      locked: false,
      all_stations: false,
      team_id: null,
      customer_id: null,
      last_login_at: null,
      roles: ['COORD'],
      station_ids: [3],
      version: 1,
      created_at: db.users[0]!.created_at,
      updated_at: db.users[0]!.updated_at,
    });
    db.session = { user_id: southCoordId, csrf_token: 'south-coord-tok' };
    mockDb.save(db);
    http.setCsrfToken('south-coord-tok');

    const snapshotBefore = mockDb.load();
    await expect(simulateEmail(http)).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    } satisfies Partial<ApiRequestError>);
    expect(mockDb.load()).toEqual(snapshotBefore);
  });
});
