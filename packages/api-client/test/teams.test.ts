import type {
  CreateStationInput,
  CreateTeamInput,
  StationDto,
  TeamDto,
  UpdateStationInput,
  UpdateTeamInput,
} from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  expectExactIdSet,
  expectSafe as expectSafeTeam,
} from '../../../apps/web/e2e/helpers-core.js';
import {
  ApiRequestError,
  createHttp,
  createStation,
  createTeam,
  listTeams,
  updateStation,
  updateTeam,
} from '../src/index.js';

function expectSafe(condition: boolean, fixedMessage: string): void {
  if (condition !== true) {
    throw new Error(fixedMessage);
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function inputToUrl(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

function getHeader(headers: HeadersInit | undefined, name: string): string | null {
  return new Headers(headers).get(name);
}

describe('stations endpoints (@vpm/api-client — AD-02)', () => {
  it('createStation calls POST /stations with CSRF header, credentials include, optional AbortSignal, and preserves false and null fields', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const created: StationDto = {
      id: 12,
      parent_id: 2,
      name: 'Trạm Con B',
      type: 'BRANCH',
      province: null,
      city: null,
      active: false,
      version: 1,
      created_at: '2026-12-19T08:00:00+07:00',
      updated_at: '2026-12-19T08:00:00+07:00',
    };

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(created, 201));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const csrfValue = 'csrf-station-create';
    http.setCsrfToken(csrfValue);

    const controller = new AbortController();
    const input: CreateStationInput = {
      parent_id: 2,
      name: 'Trạm Con B',
      type: 'BRANCH',
      province: null,
      city: null,
      active: false,
    };

    const result = await createStation(http, input, controller.signal);

    expect(result).toEqual(created);
    expectSafe(calls.length === 1, 'Expected exactly one POST /stations request');

    const firstCall = calls[0];
    const parsed = new URL(firstCall!.url);
    expect(parsed.pathname).toBe('/api/v1/stations');
    expect(firstCall?.init?.method).toBe('POST');
    expect(firstCall?.init?.credentials).toBe('include');
    expect(firstCall?.init?.signal).toBe(controller.signal);
    expectSafe(
      getHeader(firstCall?.init?.headers, 'X-CSRF-Token') === csrfValue,
      'POST /stations must include the active X-CSRF-Token header',
    );

    const rawBody = firstCall?.init?.body;
    expect(typeof rawBody).toBe('string');
    const sentBody = JSON.parse(rawBody as string) as Record<string, unknown>;
    expect(sentBody).toStrictEqual({
      parent_id: 2,
      name: 'Trạm Con B',
      type: 'BRANCH',
      province: null,
      city: null,
      active: false,
    });
  });

  it('updateStation calls PUT /stations/:id preserving parent_id, OPT/BRANCH, active=false, nullable province/city, and optional AbortSignal', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const updated: StationDto = {
      id: 25,
      parent_id: 10,
      name: 'Trạm Đầu Phạm Vi Đổi Tên',
      type: 'OPT',
      province: 'Hà Nội',
      city: null,
      active: false,
      version: 2,
      created_at: '2026-12-19T08:00:00+07:00',
      updated_at: '2026-12-19T09:00:00+07:00',
    };

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(updated, 200));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const csrfValue = 'csrf-station-update';
    http.setCsrfToken(csrfValue);

    const controller = new AbortController();
    const input: UpdateStationInput = {
      parent_id: 10,
      name: 'Trạm Đầu Phạm Vi Đổi Tên',
      type: 'OPT',
      province: 'Hà Nội',
      city: null,
      active: false,
      base_version: 1,
    };

    const result = await updateStation(http, 25, input, controller.signal);

    expect(result).toEqual(updated);
    expectSafe(calls.length === 1, 'Expected exactly one PUT /stations/:id request');

    const firstCall = calls[0];
    const parsed = new URL(firstCall!.url);
    expect(parsed.pathname).toBe('/api/v1/stations/25');
    expect(firstCall?.init?.method).toBe('PUT');
    expect(firstCall?.init?.credentials).toBe('include');
    expect(firstCall?.init?.signal).toBe(controller.signal);
    expectSafe(
      getHeader(firstCall?.init?.headers, 'X-CSRF-Token') === csrfValue,
      'PUT /stations/:id must include the active X-CSRF-Token header',
    );

    const rawBody = firstCall?.init?.body;
    expect(typeof rawBody).toBe('string');
    const sentBody = JSON.parse(rawBody as string) as Record<string, unknown>;
    expect(sentBody).toStrictEqual({
      parent_id: 10,
      name: 'Trạm Đầu Phạm Vi Đổi Tên',
      type: 'OPT',
      province: 'Hà Nội',
      city: null,
      active: false,
      base_version: 1,
    });
  });

  it('updateStation surfaces 422 STATION_CYCLE and createStation surfaces 403 FORBIDDEN without retrying', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            code: 'STATION_CYCLE',
            message: 'Setting this parent would create a cycle in the station hierarchy',
          },
          422,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            code: 'FORBIDDEN',
            message: 'Cannot create root station without all-station scope',
          },
          403,
        ),
      );

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('csrf-errors');

    await expect(
      updateStation(http, 5, {
        parent_id: 5,
        name: 'Tự làm cha',
        type: 'OPT',
        province: null,
        city: null,
        active: true,
        base_version: 1,
      }),
    ).rejects.toMatchObject({
      status: 422,
      code: 'STATION_CYCLE',
    });

    let caught: unknown;
    try {
      await createStation(http, {
        parent_id: null,
        name: 'Trạm gốc không phép',
        type: 'OPT',
        province: null,
        city: null,
        active: true,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiRequestError);
    expect((caught as ApiRequestError).status).toBe(403);
    expect((caught as ApiRequestError).code).toBe('FORBIDDEN');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('teams endpoints (@vpm/api-client — AD-06)', () => {
  it('07B-1: listTeams calls GET /teams with optional station_id query and signal', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const teams: TeamDto[] = [
      {
        id: 101,
        station_id: 22,
        name: 'Nhóm KTV 1',
        lead_user_id: 5,
        lead_full_name: 'Trưởng Nhóm',
        active: true,
        members: [
          { id: 8, full_name: 'KTV A' },
          { id: 9, full_name: 'KTV B' },
        ],
        version: 1,
        created_at: '2026-12-20T08:00:00+07:00',
        updated_at: '2026-12-20T09:00:00+07:00',
      },
    ];

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(teams, 200));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const controller = new AbortController();

    const allResult = await listTeams(http, undefined, controller.signal);
    const filteredResult = await listTeams(http, { station_id: 22 }, controller.signal);

    for (const result of [allResult, filteredResult]) {
      expectExactIdSet(
        result.map((team) => team.id),
        [101],
        'GET /teams response team ids',
      );
      const returnedTeam = result[0];
      const expectedTeam = teams[0]!;
      expectSafeTeam(
        returnedTeam?.id === expectedTeam.id &&
          returnedTeam?.station_id === expectedTeam.station_id &&
          returnedTeam?.name === expectedTeam.name &&
          returnedTeam?.lead_user_id === expectedTeam.lead_user_id &&
          returnedTeam?.lead_full_name === expectedTeam.lead_full_name &&
          returnedTeam?.active === expectedTeam.active &&
          returnedTeam?.version === expectedTeam.version &&
          returnedTeam?.created_at === expectedTeam.created_at &&
          returnedTeam?.updated_at === expectedTeam.updated_at,
        'GET /teams response metadata must match',
      );
      expectSafeTeam(
        Array.isArray(returnedTeam?.members),
        'GET /teams response must include members',
      );
      expectExactIdSet(
        (returnedTeam?.members ?? []).map((member) => member.id),
        expectedTeam.members.map((member) => member.id),
        'GET /teams response member ids',
        { ordered: true },
      );
      expectSafeTeam(
        returnedTeam?.members.every(
          (member, index) => member.full_name === expectedTeam.members[index]?.full_name,
        ) === true,
        'GET /teams response member names must match',
      );
    }
    expectSafeTeam(calls.length === 2, 'Expected two GET /teams calls');

    const urlAll = new URL(calls[0]!.url);
    expect(urlAll.pathname).toBe('/api/v1/teams');
    expect(urlAll.search).toBe('');
    expect(calls[0]?.init?.method).toBe('GET');
    expect(calls[0]?.init?.credentials).toBe('include');
    expect(calls[0]?.init?.signal).toBe(controller.signal);

    const urlFiltered = new URL(calls[1]!.url);
    expect(urlFiltered.pathname).toBe('/api/v1/teams');
    expect(urlFiltered.searchParams.get('station_id')).toBe('22');
    expect(calls[1]?.init?.signal).toBe(controller.signal);
  });

  it('07B-1: createTeam calls POST /teams without member_ids, preserves active=false, sends CSRF and signal', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const created: TeamDto = {
      id: 201,
      station_id: 33,
      name: 'Nhóm Trạm Con',
      lead_user_id: 14,
      lead_full_name: 'Trưởng Nhóm',
      active: false,
      members: [],
      version: 1,
      created_at: '2026-12-20T08:00:00+07:00',
      updated_at: '2026-12-20T08:00:00+07:00',
    };

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(created, 201));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const csrfValue = 'csrf-team-create';
    http.setCsrfToken(csrfValue);

    const controller = new AbortController();
    const input: CreateTeamInput = {
      station_id: 33,
      name: 'Nhóm Trạm Con',
      lead_user_id: 14,
      active: false,
    };

    const createdResult = await createTeam(http, input, controller.signal);

    expectSafeTeam(
      createdResult?.id === created.id &&
        createdResult?.station_id === created.station_id &&
        createdResult?.name === created.name &&
        createdResult?.lead_user_id === created.lead_user_id &&
        createdResult?.lead_full_name === created.lead_full_name &&
        createdResult?.active === created.active &&
        createdResult?.version === created.version &&
        createdResult?.created_at === created.created_at &&
        createdResult?.updated_at === created.updated_at,
      'POST /teams result metadata must match',
    );
    expectSafeTeam(
      Array.isArray(createdResult?.members),
      'POST /teams result must include members',
    );
    expectExactIdSet(
      (createdResult?.members ?? []).map((member) => member.id),
      created.members.map((member) => member.id),
      'POST /teams result member ids',
      { ordered: true },
    );
    expectSafeTeam(
      createdResult?.members.every(
        (member, index) => member.full_name === created.members[index]?.full_name,
      ) === true,
      'POST /teams result member names must match',
    );
    expectSafeTeam(calls.length === 1, 'Expected exactly one POST /teams request');

    const firstCall = calls[0];
    const parsed = new URL(firstCall!.url);
    expect(parsed.pathname).toBe('/api/v1/teams');
    expect(firstCall?.init?.method).toBe('POST');
    expect(firstCall?.init?.credentials).toBe('include');
    expect(firstCall?.init?.signal).toBe(controller.signal);
    expectSafeTeam(
      getHeader(firstCall?.init?.headers, 'X-CSRF-Token') === csrfValue,
      'POST /teams must include the active X-CSRF-Token header',
    );

    const rawBody = firstCall?.init?.body;
    expect(typeof rawBody).toBe('string');
    const sentBody = JSON.parse(rawBody as string) as Record<string, unknown>;
    expect(sentBody).toStrictEqual({
      station_id: 33,
      name: 'Nhóm Trạm Con',
      lead_user_id: 14,
      active: false,
    });
    expect('member_ids' in sentBody).toBe(false);
  });

  it('07B-1 & 07B-2: updateTeam calls PUT /teams/:id with full member_ids (non-empty and empty []), active=false, and never sends station_id', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const updatedWithMembers: TeamDto = {
      id: 201,
      station_id: 33,
      name: 'Nhóm Đã Đổi Trưởng',
      lead_user_id: 15,
      lead_full_name: 'Trưởng Nhóm',
      active: true,
      members: [
        { id: 31, full_name: 'KTV 1' },
        { id: 32, full_name: 'KTV 2' },
      ],
      version: 2,
      created_at: '2026-12-20T08:00:00+07:00',
      updated_at: '2026-12-20T09:00:00+07:00',
    };
    const updatedEmpty: TeamDto = {
      ...updatedWithMembers,
      active: false,
      members: [],
      version: 3,
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce((input, init) => {
        calls.push({ url: inputToUrl(input), init });
        return Promise.resolve(jsonResponse(updatedWithMembers, 200));
      })
      .mockImplementationOnce((input, init) => {
        calls.push({ url: inputToUrl(input), init });
        return Promise.resolve(jsonResponse(updatedEmpty, 200));
      });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const csrfValue = 'csrf-team-update';
    http.setCsrfToken(csrfValue);
    const controller = new AbortController();

    const firstInput: UpdateTeamInput = {
      name: 'Nhóm Đã Đổi Trưởng',
      lead_user_id: 15,
      active: true,
      member_ids: [31, 32],
      base_version: 1,
    };
    const firstResult = await updateTeam(http, 201, firstInput, controller.signal);
    expectSafeTeam(
      firstResult?.id === updatedWithMembers.id &&
        firstResult?.station_id === updatedWithMembers.station_id &&
        firstResult?.name === updatedWithMembers.name &&
        firstResult?.lead_user_id === updatedWithMembers.lead_user_id &&
        firstResult?.lead_full_name === updatedWithMembers.lead_full_name &&
        firstResult?.active === updatedWithMembers.active &&
        firstResult?.version === updatedWithMembers.version &&
        firstResult?.created_at === updatedWithMembers.created_at &&
        firstResult?.updated_at === updatedWithMembers.updated_at,
      'PUT with selected members metadata must match',
    );
    expectSafeTeam(
      Array.isArray(firstResult?.members),
      'PUT with selected members must include members',
    );
    expectExactIdSet(
      (firstResult?.members ?? []).map((member) => member.id),
      updatedWithMembers.members.map((member) => member.id),
      'PUT with selected members member ids',
      { ordered: true },
    );
    expectSafeTeam(
      firstResult?.members.every(
        (member, index) => member.full_name === updatedWithMembers.members[index]?.full_name,
      ) === true,
      'PUT with selected members member names must match',
    );

    const secondInput: UpdateTeamInput = {
      name: 'Nhóm Đã Đổi Trưởng',
      lead_user_id: 15,
      active: false,
      member_ids: [],
      base_version: 2,
    };
    const secondResult = await updateTeam(http, 201, secondInput, controller.signal);
    expectSafeTeam(
      secondResult?.id === updatedEmpty.id &&
        secondResult?.station_id === updatedEmpty.station_id &&
        secondResult?.name === updatedEmpty.name &&
        secondResult?.lead_user_id === updatedEmpty.lead_user_id &&
        secondResult?.lead_full_name === updatedEmpty.lead_full_name &&
        secondResult?.active === updatedEmpty.active &&
        secondResult?.version === updatedEmpty.version &&
        secondResult?.created_at === updatedEmpty.created_at &&
        secondResult?.updated_at === updatedEmpty.updated_at,
      'PUT with empty membership metadata must match',
    );
    expectSafeTeam(
      Array.isArray(secondResult?.members),
      'PUT with empty membership must include members',
    );
    expectExactIdSet(
      (secondResult?.members ?? []).map((member) => member.id),
      updatedEmpty.members.map((member) => member.id),
      'PUT with empty membership member ids',
      { ordered: true },
    );
    expectSafeTeam(
      secondResult?.members.every(
        (member, index) => member.full_name === updatedEmpty.members[index]?.full_name,
      ) === true,
      'PUT with empty membership member names must match',
    );

    expectSafeTeam(calls.length === 2, 'Expected exactly two PUT /teams/:id requests');

    const firstCall = calls[0]!;
    expect(new URL(firstCall.url).pathname).toBe('/api/v1/teams/201');
    expect(firstCall.init?.method).toBe('PUT');
    expect(firstCall.init?.credentials).toBe('include');
    expect(firstCall.init?.signal).toBe(controller.signal);
    expectSafeTeam(
      getHeader(firstCall.init?.headers, 'X-CSRF-Token') === csrfValue,
      'PUT /teams/:id must include the active X-CSRF-Token header',
    );
    const sentFirst = JSON.parse(firstCall.init?.body as string) as Record<string, unknown>;
    expect(sentFirst).toStrictEqual({
      name: 'Nhóm Đã Đổi Trưởng',
      lead_user_id: 15,
      active: true,
      member_ids: [31, 32],
      base_version: 1,
    });
    expect('station_id' in sentFirst).toBe(false);

    const secondCall = calls[1]!;
    const sentSecond = JSON.parse(secondCall.init?.body as string) as Record<string, unknown>;
    expect(sentSecond).toStrictEqual({
      name: 'Nhóm Đã Đổi Trưởng',
      lead_user_id: 15,
      active: false,
      member_ids: [],
      base_version: 2,
    });
  });

  it('07B-5 & 07B-6 & 07B-7: surfaces 403, 404, 422 team error codes and 409 CONFLICT without retrying', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ code: 'FORBIDDEN', message: 'forbidden' }, 403))
      .mockResolvedValueOnce(jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ code: 'TEAM_LEAD_NOT_ELIGIBLE', message: 'lead' }, 422))
      .mockResolvedValueOnce(
        jsonResponse({ code: 'TEAM_LEAD_OUT_OF_SCOPE', message: 'scope' }, 422),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          { code: 'TEAM_MEMBER_OUT_OF_SCOPE', message: 'members', details: { user_ids: [99] } },
          422,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({ code: 'CONFLICT', message: 'conflict', details: { user_id: 88 } }, 409),
      );

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('csrf-team-errors');

    const expectApiError = async (
      action: () => Promise<unknown>,
      expectedStatus: number,
      expectedCode: string,
      label: string,
    ): Promise<void> => {
      let caught: unknown;
      try {
        await action();
      } catch (err) {
        caught = err;
      }
      expectSafeTeam(
        caught instanceof ApiRequestError &&
          caught.status === expectedStatus &&
          caught.code === expectedCode,
        label,
      );
    };

    await expectApiError(
      () => createTeam(http, { station_id: 1, name: 'N1', lead_user_id: 2, active: true }),
      403,
      'FORBIDDEN',
      'createTeam must surface 403 FORBIDDEN',
    );
    await expectApiError(
      () =>
        updateTeam(http, 999, {
          name: 'N1',
          lead_user_id: 2,
          active: true,
          member_ids: [],
          base_version: 1,
        }),
      404,
      'NOT_FOUND',
      'updateTeam must surface 404 NOT_FOUND',
    );
    await expectApiError(
      () => createTeam(http, { station_id: 1, name: 'N1', lead_user_id: 2, active: true }),
      422,
      'TEAM_LEAD_NOT_ELIGIBLE',
      'createTeam must surface 422 TEAM_LEAD_NOT_ELIGIBLE',
    );
    await expectApiError(
      () => createTeam(http, { station_id: 1, name: 'N1', lead_user_id: 3, active: true }),
      422,
      'TEAM_LEAD_OUT_OF_SCOPE',
      'createTeam must surface 422 TEAM_LEAD_OUT_OF_SCOPE',
    );
    await expectApiError(
      () =>
        updateTeam(http, 5, {
          name: 'N1',
          lead_user_id: 2,
          active: true,
          member_ids: [99],
          base_version: 1,
        }),
      422,
      'TEAM_MEMBER_OUT_OF_SCOPE',
      'updateTeam must surface 422 TEAM_MEMBER_OUT_OF_SCOPE',
    );
    await expectApiError(
      () =>
        updateTeam(http, 5, {
          name: 'N1',
          lead_user_id: 2,
          active: true,
          member_ids: [88],
          base_version: 1,
        }),
      409,
      'CONFLICT',
      'updateTeam must surface 409 CONFLICT',
    );
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
});
