import {
  ApiRequestError,
  createHttp,
  listCandidates,
  listCatalog,
  listCustomers,
  listEquipment,
  listSlaLevels,
  listStations,
  listUsers,
  login,
} from '@vpm/api-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_PASSWORD } from '../db/accounts';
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

describe('MSW org, customers, equipment, SLA, catalog handlers', () => {
  it('admin sees 3 stations, 18 users, 60 equipment, 3 customers with signature_stage, 4 SLA levels', async () => {
    await signInAs('admin');

    const stations = await listStations(http);
    expect(stations).toHaveLength(3);
    expect(stations.map((s) => s.id)).toEqual([1, 2, 3]);

    const users = await listUsers(http, { page_size: 50 });
    expect(users.total).toBe(18);
    expect(users.items).toHaveLength(18);

    const equipment = await listEquipment(http, { page_size: 100 });
    expect(equipment.total).toBe(60);
    expect(equipment.items).toHaveLength(60);

    const customers = await listCustomers(http);
    expect(customers.total).toBe(3);
    expect(customers.items.every((c) => c.signature_stage !== undefined)).toBe(true);

    const slaLevels = await listSlaLevels(http);
    expect(slaLevels).toHaveLength(4);
  });

  it('dieuphoi.mb sees 1 station, 20 equipment, 3 customers without signature_stage, 5 KTV candidates in North, 404 for South', async () => {
    await signInAs('dieuphoi.mb');

    const stations = await listStations(http);
    expect(stations).toHaveLength(1);
    expect(stations[0]?.id).toBe(1);

    const equipment = await listEquipment(http, { page_size: 100 });
    expect(equipment.total).toBe(20);
    expect(equipment.items.every((e) => e.station_id === 1)).toBe(true);

    const customers = await listCustomers(http);
    expect(customers.total).toBe(3);
    expect(customers.items.every((c) => !Object.hasOwn(c, 'signature_stage'))).toBe(true);

    const candidates = await listCandidates(http, { station_id: 1 });
    const ktvCandidates = candidates.filter(
      (c) => c.roles.includes('ENG') || c.roles.includes('TEAM_LEAD'),
    );
    expect(ktvCandidates).toHaveLength(5);

    await expect(listCandidates(http, { station_id: 3 })).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    } satisfies Partial<ApiRequestError>);
  });

  it('nganhang.a gets 403 on stations, 200 on valid catalog group, 404 on unknown catalog group', async () => {
    await signInAs('nganhang.a');

    await expect(listStations(http)).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    } satisfies Partial<ApiRequestError>);

    const items = await listCatalog(http, 'EQUIPMENT_TYPE');
    expect(items.length).toBeGreaterThan(0);

    await expect(listCatalog(http, 'UNKNOWN_GROUP')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    } satisfies Partial<ApiRequestError>);
  });
});
