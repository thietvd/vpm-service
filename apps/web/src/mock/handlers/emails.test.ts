import { createHttp, getEmail, getMe, getTicket, listEmails, login } from '@vpm/api-client';
import { reset, simulateEmail } from '@vpm/api-client/demo';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_PASSWORD } from '../db/accounts';
import { DEMO_EQUIPMENT } from '../db/seed';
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
  it('simulateEmail creates 1 NEW ticket with bidirectional email link and reset restores data keeping session', async () => {
    await signInAs('dieuphoi.mb');

    const beforeEmails = await listEmails(http, { page_size: 100 });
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
    expect(afterEmails.total).toBe(beforeEmails.total + 1);

    const resetRes = await reset(http);
    expect(resetRes.user.username).toBe('dieuphoi.mb');

    const me = await getMe(http);
    expect(me.username).toBe('dieuphoi.mb');

    const restoredEmails = await listEmails(http, { page_size: 100 });
    expect(restoredEmails.total).toBe(beforeEmails.total);
  });
});
