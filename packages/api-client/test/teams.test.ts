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

function teamDtoMatches(actual: TeamDto, expected: TeamDto): boolean {
  return (
    actual.id === expected.id &&
    actual.station_id === expected.station_id &&
    actual.name === expected.name &&
    actual.lead_user_id === expected.lead_user_id &&
    actual.active === expected.active &&
    actual.created_at === expected.created_at &&
    actual.updated_at === expected.updated_at &&
    Array.isArray(actual.members) &&
    actual.members.length === expected.members.length &&
    actual.members.every(
      (member, idx) =>
        member.id === expected.members[idx]?.id &&
        member.full_name === expected.members[idx]?.full_name,
    )
  );
}

describe('teams endpoints (@vpm/api-client — AD-06)', () => {
  it('07B-1: listTeams calls GET /teams with optional station_id query and signal', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const teams: TeamDto[] = [
      {
        id: 101,
        station_id: 22,
        name: 'Nhóm KTV 1',
        lead_user_id: 5,
        active: true,
        members: [
          { id: 8, full_name: 'KTV A' },
          { id: 9, full_name: 'KTV B' },
        ],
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

    expectSafe(
      allResult.length === teams.length &&
        allResult.every((item, idx) => teamDtoMatches(item, teams[idx]!)),
      'listTeams without filter must return expected TeamDto list',
    );
    expectSafe(
      filteredResult.length === teams.length &&
        filteredResult.every((item, idx) => teamDtoMatches(item, teams[idx]!)),
      'listTeams with station_id must return expected TeamDto list',
    );
    expectSafe(calls.length === 2, 'Expected two GET /teams calls');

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
      active: false,
      members: [],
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

    expectSafe(
      teamDtoMatches(createdResult, created),
      'createTeam must return expected TeamDto payload',
    );
    expectSafe(calls.length === 1, 'Expected exactly one POST /teams request');

    const firstCall = calls[0];
    const parsed = new URL(firstCall!.url);
    expect(parsed.pathname).toBe('/api/v1/teams');
    expect(firstCall?.init?.method).toBe('POST');
    expect(firstCall?.init?.credentials).toBe('include');
    expect(firstCall?.init?.signal).toBe(controller.signal);
    expectSafe(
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
      active: true,
      members: [
        { id: 31, full_name: 'KTV 1' },
        { id: 32, full_name: 'KTV 2' },
      ],
      created_at: '2026-12-20T08:00:00+07:00',
      updated_at: '2026-12-20T09:00:00+07:00',
    };
    const updatedEmpty: TeamDto = {
      ...updatedWithMembers,
      active: false,
      members: [],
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
    };
    const firstResult = await updateTeam(http, 201, firstInput, controller.signal);
    expectSafe(
      teamDtoMatches(firstResult, updatedWithMembers),
      'updateTeam with members must return expected TeamDto payload',
    );

    const secondInput: UpdateTeamInput = {
      name: 'Nhóm Đã Đổi Trưởng',
      lead_user_id: 15,
      active: false,
      member_ids: [],
    };
    const secondResult = await updateTeam(http, 201, secondInput, controller.signal);
    expectSafe(
      teamDtoMatches(secondResult, updatedEmpty),
      'updateTeam with empty members must return expected TeamDto payload',
    );

    expectSafe(calls.length === 2, 'Expected exactly two PUT /teams/:id requests');

    const firstCall = calls[0]!;
    expect(new URL(firstCall.url).pathname).toBe('/api/v1/teams/201');
    expect(firstCall.init?.method).toBe('PUT');
    expect(firstCall.init?.credentials).toBe('include');
    expect(firstCall.init?.signal).toBe(controller.signal);
    expectSafe(
      getHeader(firstCall.init?.headers, 'X-CSRF-Token') === csrfValue,
      'PUT /teams/:id must include the active X-CSRF-Token header',
    );
    const sentFirst = JSON.parse(firstCall.init?.body as string) as Record<string, unknown>;
    expect(sentFirst).toStrictEqual({
      name: 'Nhóm Đã Đổi Trưởng',
      lead_user_id: 15,
      active: true,
      member_ids: [31, 32],
    });
    expect('station_id' in sentFirst).toBe(false);

    const secondCall = calls[1]!;
    const sentSecond = JSON.parse(secondCall.init?.body as string) as Record<string, unknown>;
    expect(sentSecond).toStrictEqual({
      name: 'Nhóm Đã Đổi Trưởng',
      lead_user_id: 15,
      active: false,
      member_ids: [],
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
      expectSafe(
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
      () => updateTeam(http, 999, { name: 'N1', lead_user_id: 2, active: true, member_ids: [] }),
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
      () => updateTeam(http, 5, { name: 'N1', lead_user_id: 2, active: true, member_ids: [99] }),
      422,
      'TEAM_MEMBER_OUT_OF_SCOPE',
      'updateTeam must surface 422 TEAM_MEMBER_OUT_OF_SCOPE',
    );
    await expectApiError(
      () => updateTeam(http, 5, { name: 'N1', lead_user_id: 2, active: true, member_ids: [88] }),
      409,
      'CONFLICT',
      'updateTeam must surface 409 CONFLICT',
    );
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
});
