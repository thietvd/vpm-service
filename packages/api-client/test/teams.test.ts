import type { CreateStationInput, StationDto, UpdateStationInput } from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError, createHttp, createStation, updateStation } from '../src/index.js';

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

// Task 7B (AD-06 teams endpoints tests) will be appended below.
