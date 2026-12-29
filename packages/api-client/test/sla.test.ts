import type {
  CreateSlaLevelInput,
  SlaConfigDto,
  SlaLevelDto,
  UpdateHolidaysInput,
  UpdateSlaConfigInput,
  UpdateSlaLevelInput,
  WorkCalendarDto,
} from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import {
  createCalendar,
  createHttp,
  createSlaLevel,
  getSlaConfig,
  listCalendars,
  updateCalendar,
  updateHolidays,
  updateSlaConfig,
  updateSlaLevel,
  type CreateCalendarBody,
  type UpdateCalendarBody,
} from '../src/index.js';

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

const SAMPLE_LEVEL: SlaLevelDto = {
  id: 10,
  name: 'Mức Vàng',
  active: false,
  commitments: {
    without_part: null,
    with_part: null,
  },
  created_at: '2026-12-20T08:00:00+07:00',
  updated_at: '2026-12-20T08:00:00+07:00',
};

const SAMPLE_CONFIG: SlaConfigDto = {
  customer_id: 22,
  feedback_threshold_minutes: 30,
  early_arrival_warn_minutes: 180,
  subtract_pause: false,
  running_hours_per_day: 13,
  rule_version: 1,
  is_default: false,
};

const SAMPLE_CALENDAR: WorkCalendarDto = {
  id: 41,
  customer_id: 22,
  station_id: null,
  weekday_start: '08:30',
  weekday_end: '18:00',
  saturday_start: null,
  saturday_end: null,
  sunday_start: null,
  sunday_end: null,
  timezone: '+07:00',
  version: 1,
  effective_from: '2026-12-20T08:00:00+07:00',
  holidays: [],
  can_edit: true,
  created_at: '2026-12-20T08:00:00+07:00',
  updated_at: '2026-12-20T08:00:00+07:00',
};

describe('SLA endpoints (@vpm/api-client — Task 11)', () => {
  it('11-C1: createSlaLevel and updateSlaLevel send exact URL, method, CSRF, signal, preserve false/null, and reject duplicate with_part before fetch', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce((input, init) => {
        calls.push({ url: inputToUrl(input), init });
        return Promise.resolve(jsonResponse(SAMPLE_LEVEL, 201));
      })
      .mockImplementationOnce((input, init) => {
        calls.push({ url: inputToUrl(input), init });
        return Promise.resolve(jsonResponse(SAMPLE_LEVEL, 200));
      })
      // Lệnh thừa vẫn nhận phản hồi hợp lệ, để ca đỏ ở số lần HTTP chứ không ở lỗi của mock.
      .mockImplementation(() => Promise.resolve(jsonResponse(SAMPLE_LEVEL, 200)));

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const csrfValue = 'csrf-sla-levels';
    http.setCsrfToken(csrfValue);
    const controller = new AbortController();

    const createInput: CreateSlaLevelInput = { name: '  Mức Vàng  ', active: false };
    const created = await createSlaLevel(http, createInput, controller.signal);
    expectSafe(created.id === SAMPLE_LEVEL.id, 'createSlaLevel must return parsed DTO');

    const updateInput: UpdateSlaLevelInput = {
      active: false,
      commitments: [
        {
          with_part: false,
          response_hours: 1.5,
          handling_hours: 3,
          tat_hours: 6,
          early_arrival_warn_minutes: null,
          base_version: null,
        },
      ],
    };
    const updated = await updateSlaLevel(http, 10, updateInput, controller.signal);
    expectSafe(updated.id === SAMPLE_LEVEL.id, 'updateSlaLevel must return parsed DTO');

    expectSafe(calls.length === 2, 'Expected exactly two level write requests');

    const postCall = calls[0]!;
    expect(new URL(postCall.url).pathname).toBe('/api/v1/sla/levels');
    expect(postCall.init?.method).toBe('POST');
    expect(postCall.init?.credentials).toBe('include');
    expect(postCall.init?.signal).toBe(controller.signal);
    expectSafe(
      getHeader(postCall.init?.headers, 'X-CSRF-Token') === csrfValue,
      'POST /sla/levels must send active CSRF header',
    );
    const postBody = JSON.parse(postCall.init?.body as string) as Record<string, unknown>;
    expect(postBody).toStrictEqual({ name: 'Mức Vàng', active: false });

    const putCall = calls[1]!;
    expect(new URL(putCall.url).pathname).toBe('/api/v1/sla/levels/10');
    expect(putCall.init?.method).toBe('PUT');
    expect(putCall.init?.credentials).toBe('include');
    expect(putCall.init?.signal).toBe(controller.signal);
    expectSafe(
      getHeader(putCall.init?.headers, 'X-CSRF-Token') === csrfValue,
      'PUT /sla/levels/:id must send active CSRF header',
    );
    const putBody = JSON.parse(putCall.init?.body as string) as Record<string, unknown>;
    expect(Object.hasOwn(putBody, 'name')).toBe(false);
    expect(putBody).toStrictEqual({
      active: false,
      commitments: [
        {
          with_part: false,
          response_hours: 1.5,
          handling_hours: 3,
          tat_hours: 6,
          early_arrival_warn_minutes: null,
          base_version: null,
        },
      ],
    });
    const sentCommitments = putBody['commitments'] as Array<Record<string, unknown>>;
    expect(Object.hasOwn(sentCommitments[0]!, 'base_version')).toBe(true);
    expect(sentCommitments[0]!['base_version']).toBeNull();
    expect(Object.hasOwn(sentCommitments[0]!, 'early_arrival_warn_minutes')).toBe(true);
    expect(sentCommitments[0]!['early_arrival_warn_minutes']).toBeNull();

    // Duplicate with_part must be rejected by shared schema before fetch is called
    const duplicateInput: UpdateSlaLevelInput = {
      commitments: [
        {
          with_part: true,
          response_hours: 1,
          handling_hours: 2,
          tat_hours: 4,
          early_arrival_warn_minutes: null,
          base_version: null,
        },
        {
          with_part: true,
          response_hours: 2,
          handling_hours: 3,
          tat_hours: 5,
          early_arrival_warn_minutes: 60,
          base_version: 2,
        },
      ],
    };
    let rejected = false;
    try {
      await updateSlaLevel(http, 10, duplicateInput);
    } catch {
      rejected = true;
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expectSafe(rejected, 'Duplicate with_part must be rejected');
  });

  it('11-C1: getSlaConfig and updateSlaConfig send exact URL, method, CSRF, signal, and keep false and null base_version', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce((input, init) => {
        calls.push({ url: inputToUrl(input), init });
        return Promise.resolve(jsonResponse(SAMPLE_CONFIG, 200));
      })
      .mockImplementationOnce((input, init) => {
        calls.push({ url: inputToUrl(input), init });
        return Promise.resolve(jsonResponse(SAMPLE_CONFIG, 200));
      });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const csrfValue = 'csrf-sla-config';
    http.setCsrfToken(csrfValue);
    const controller = new AbortController();

    const loaded = await getSlaConfig(http, 22, controller.signal);
    expectSafe(loaded.customer_id === 22, 'getSlaConfig must return DTO');

    const updateInput: UpdateSlaConfigInput = {
      feedback_threshold_minutes: 30,
      early_arrival_warn_minutes: 180,
      subtract_pause: false,
      running_hours_per_day: 13,
      base_version: null,
    };
    const saved = await updateSlaConfig(http, 22, updateInput, controller.signal);
    expectSafe(saved.customer_id === 22, 'updateSlaConfig must return DTO');

    expectSafe(calls.length === 2, 'Expected one GET and one PUT for SLA config');

    const getCall = calls[0]!;
    expect(new URL(getCall.url).pathname).toBe('/api/v1/customers/22/sla-config');
    expect(getCall.init?.method).toBe('GET');
    expect(getCall.init?.credentials).toBe('include');
    expect(getCall.init?.signal).toBe(controller.signal);

    const putCall = calls[1]!;
    expect(new URL(putCall.url).pathname).toBe('/api/v1/customers/22/sla-config');
    expect(putCall.init?.method).toBe('PUT');
    expect(putCall.init?.credentials).toBe('include');
    expect(putCall.init?.signal).toBe(controller.signal);
    expectSafe(
      getHeader(putCall.init?.headers, 'X-CSRF-Token') === csrfValue,
      'PUT /customers/:id/sla-config must send active CSRF header',
    );
    const putBody = JSON.parse(putCall.init?.body as string) as Record<string, unknown>;
    expect(putBody).toStrictEqual({
      feedback_threshold_minutes: 30,
      early_arrival_warn_minutes: 180,
      subtract_pause: false,
      running_hours_per_day: 13,
      base_version: null,
    });
    expect(Object.hasOwn(putBody, 'base_version')).toBe(true);
    expect(putBody['base_version']).toBeNull();
  });

  it('11-C1: listCalendars, createCalendar, updateCalendar, and updateHolidays send exact URL, method, CSRF, signal, and wire JSON', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce((input, init) => {
        calls.push({ url: inputToUrl(input), init });
        return Promise.resolve(jsonResponse([SAMPLE_CALENDAR], 200));
      })
      .mockImplementationOnce((input, init) => {
        calls.push({ url: inputToUrl(input), init });
        return Promise.resolve(jsonResponse(SAMPLE_CALENDAR, 201));
      })
      .mockImplementationOnce((input, init) => {
        calls.push({ url: inputToUrl(input), init });
        return Promise.resolve(jsonResponse(SAMPLE_CALENDAR, 200));
      })
      .mockImplementationOnce((input, init) => {
        calls.push({ url: inputToUrl(input), init });
        return Promise.resolve(jsonResponse(SAMPLE_CALENDAR, 200));
      });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const csrfValue = 'csrf-sla-calendars';
    http.setCsrfToken(csrfValue);
    const controller = new AbortController();

    const list = await listCalendars(http, controller.signal);
    expectSafe(list.length === 1 && list[0]?.id === 41, 'listCalendars must return array');

    const createBody: CreateCalendarBody = {
      customer_id: 22,
      station_id: null,
      weekday_start: '08:30',
      weekday_end: '18:00',
      saturday_start: null,
      saturday_end: null,
      sunday_start: null,
      sunday_end: null,
      effective_from: '2026-12-25T00:00:00+07:00',
    };
    await createCalendar(http, createBody, controller.signal);

    const updateBody: UpdateCalendarBody = {
      weekday_start: '08:00',
      weekday_end: '17:30',
      saturday_start: '08:00',
      saturday_end: '12:00',
      sunday_start: null,
      sunday_end: null,
      base_version: 1,
    };
    await updateCalendar(http, 41, updateBody, controller.signal);

    const holidaysBody: UpdateHolidaysInput = {
      calendar_id: 41,
      base_version: 2,
      effective_from: '2027-01-01T00:00:00+07:00',
      holidays: [{ date: '2027-01-01', name: '  Tết Dương lịch  ' }],
    };
    await updateHolidays(http, holidaysBody, controller.signal);

    expectSafe(calls.length === 4, 'Expected four calendar/holiday requests');

    // GET /sla/calendars
    const listCall = calls[0]!;
    expect(new URL(listCall.url).pathname).toBe('/api/v1/sla/calendars');
    expect(listCall.init?.method).toBe('GET');
    expect(listCall.init?.credentials).toBe('include');
    expect(listCall.init?.signal).toBe(controller.signal);

    // POST /sla/calendars -> wire JSON has timezone '+07:00' and holidays: []
    const createCall = calls[1]!;
    expect(new URL(createCall.url).pathname).toBe('/api/v1/sla/calendars');
    expect(createCall.init?.method).toBe('POST');
    expect(createCall.init?.credentials).toBe('include');
    expect(createCall.init?.signal).toBe(controller.signal);
    expectSafe(
      getHeader(createCall.init?.headers, 'X-CSRF-Token') === csrfValue,
      'POST /sla/calendars must send active CSRF header',
    );
    const createWire = JSON.parse(createCall.init?.body as string) as Record<string, unknown>;
    expect(createWire).toStrictEqual({
      customer_id: 22,
      station_id: null,
      weekday_start: '08:30',
      weekday_end: '18:00',
      saturday_start: null,
      saturday_end: null,
      sunday_start: null,
      sunday_end: null,
      timezone: '+07:00',
      effective_from: '2026-12-25T00:00:00+07:00',
      holidays: [],
    });

    // PUT /sla/calendars/:id -> wire JSON has timezone '+07:00' and NO holidays, customer_id, station_id
    const updateCall = calls[2]!;
    expect(new URL(updateCall.url).pathname).toBe('/api/v1/sla/calendars/41');
    expect(updateCall.init?.method).toBe('PUT');
    expect(updateCall.init?.credentials).toBe('include');
    expect(updateCall.init?.signal).toBe(controller.signal);
    expectSafe(
      getHeader(updateCall.init?.headers, 'X-CSRF-Token') === csrfValue,
      'PUT /sla/calendars/:id must send active CSRF header',
    );
    const updateWire = JSON.parse(updateCall.init?.body as string) as Record<string, unknown>;
    expect(updateWire).toStrictEqual({
      weekday_start: '08:00',
      weekday_end: '17:30',
      saturday_start: '08:00',
      saturday_end: '12:00',
      sunday_start: null,
      sunday_end: null,
      timezone: '+07:00',
      base_version: 1,
    });
    expect(Object.hasOwn(updateWire, 'holidays')).toBe(false);
    expect(Object.hasOwn(updateWire, 'customer_id')).toBe(false);
    expect(Object.hasOwn(updateWire, 'station_id')).toBe(false);
    expect(Object.hasOwn(updateWire, 'effective_from')).toBe(false);

    // PUT /sla/holidays -> wire JSON has calendar_id, base_version, effective_from, normalized holidays
    const holidaysCall = calls[3]!;
    expect(new URL(holidaysCall.url).pathname).toBe('/api/v1/sla/holidays');
    expect(holidaysCall.init?.method).toBe('PUT');
    expect(holidaysCall.init?.credentials).toBe('include');
    expect(holidaysCall.init?.signal).toBe(controller.signal);
    expectSafe(
      getHeader(holidaysCall.init?.headers, 'X-CSRF-Token') === csrfValue,
      'PUT /sla/holidays must send active CSRF header',
    );
    const holidaysWire = JSON.parse(holidaysCall.init?.body as string) as Record<string, unknown>;
    expect(holidaysWire).toStrictEqual({
      calendar_id: 41,
      base_version: 2,
      effective_from: '2027-01-01T00:00:00+07:00',
      holidays: [{ date: '2027-01-01', name: 'Tết Dương lịch' }],
    });
  });
});
