import {
  createCalendarSchema,
  createSlaLevelSchema,
  updateCalendarSchema,
  updateHolidaysSchema,
  updateSlaConfigSchema,
  updateSlaLevelSchema,
  type CreateCalendarInput,
  type CreateSlaLevelInput,
  type SlaConfigDto,
  type SlaLevelDto,
  type UpdateCalendarInput,
  type UpdateHolidaysInput,
  type UpdateSlaConfigInput,
  type UpdateSlaLevelInput,
  type WorkCalendarDto,
} from '@vpm/shared';
import type { Http } from '../http.js';

export type CreateCalendarBody = Omit<CreateCalendarInput, 'timezone' | 'holidays'>;
export type UpdateCalendarBody = Omit<
  UpdateCalendarInput,
  'timezone' | 'holidays' | 'customer_id' | 'station_id'
>;

export function listSlaLevels(http: Http, signal?: AbortSignal): Promise<SlaLevelDto[]> {
  return http.request<SlaLevelDto[]>('GET', '/sla/levels', signal ? { signal } : undefined);
}

export function createSlaLevel(
  http: Http,
  input: CreateSlaLevelInput,
  signal?: AbortSignal,
): Promise<SlaLevelDto> {
  const parsed = createSlaLevelSchema.parse(input);
  return http.request<SlaLevelDto>('POST', '/sla/levels', {
    body: {
      name: parsed.name,
      active: parsed.active,
    },
    ...(signal ? { signal } : {}),
  });
}

export function updateSlaLevel(
  http: Http,
  id: number,
  input: UpdateSlaLevelInput,
  signal?: AbortSignal,
): Promise<SlaLevelDto> {
  const parsed = updateSlaLevelSchema.parse(input);
  const body: Record<string, unknown> = {};
  if (parsed.name !== undefined) {
    body['name'] = parsed.name;
  }
  if (parsed.active !== undefined) {
    body['active'] = parsed.active;
  }
  if (parsed.commitments !== undefined) {
    body['commitments'] = parsed.commitments.map((c) => ({
      with_part: c.with_part,
      response_hours: c.response_hours,
      handling_hours: c.handling_hours,
      tat_hours: c.tat_hours,
      early_arrival_warn_minutes: c.early_arrival_warn_minutes,
      base_version: c.base_version,
    }));
  }
  return http.request<SlaLevelDto>('PUT', `/sla/levels/${encodeURIComponent(String(id))}`, {
    body,
    ...(signal ? { signal } : {}),
  });
}

export function getSlaConfig(
  http: Http,
  customerId: number,
  signal?: AbortSignal,
): Promise<SlaConfigDto> {
  return http.request<SlaConfigDto>(
    'GET',
    `/customers/${encodeURIComponent(String(customerId))}/sla-config`,
    signal ? { signal } : undefined,
  );
}

export function updateSlaConfig(
  http: Http,
  customerId: number,
  input: UpdateSlaConfigInput,
  signal?: AbortSignal,
): Promise<SlaConfigDto> {
  const parsed = updateSlaConfigSchema.parse(input);
  return http.request<SlaConfigDto>(
    'PUT',
    `/customers/${encodeURIComponent(String(customerId))}/sla-config`,
    {
      body: {
        feedback_threshold_minutes: parsed.feedback_threshold_minutes,
        early_arrival_warn_minutes: parsed.early_arrival_warn_minutes,
        subtract_pause: parsed.subtract_pause,
        running_hours_per_day: parsed.running_hours_per_day,
        base_version: parsed.base_version,
      },
      ...(signal ? { signal } : {}),
    },
  );
}

export function listCalendars(http: Http, signal?: AbortSignal): Promise<WorkCalendarDto[]> {
  return http.request<WorkCalendarDto[]>('GET', '/sla/calendars', signal ? { signal } : undefined);
}

export function createCalendar(
  http: Http,
  input: CreateCalendarBody,
  signal?: AbortSignal,
): Promise<WorkCalendarDto> {
  const parsed = createCalendarSchema.parse(input);
  const body: Record<string, unknown> = {
    customer_id: parsed.customer_id,
    station_id: parsed.station_id,
    weekday_start: parsed.weekday_start,
    weekday_end: parsed.weekday_end,
    saturday_start: parsed.saturday_start,
    saturday_end: parsed.saturday_end,
    sunday_start: parsed.sunday_start,
    sunday_end: parsed.sunday_end,
    timezone: parsed.timezone,
    holidays: parsed.holidays,
  };
  if (parsed.effective_from !== undefined) {
    body['effective_from'] = parsed.effective_from;
  }
  return http.request<WorkCalendarDto>('POST', '/sla/calendars', {
    body,
    ...(signal ? { signal } : {}),
  });
}

export function updateCalendar(
  http: Http,
  id: number,
  input: UpdateCalendarBody,
  signal?: AbortSignal,
): Promise<WorkCalendarDto> {
  const parsed = updateCalendarSchema.parse(input);
  const body: Record<string, unknown> = {
    weekday_start: parsed.weekday_start,
    weekday_end: parsed.weekday_end,
    saturday_start: parsed.saturday_start,
    saturday_end: parsed.saturday_end,
    sunday_start: parsed.sunday_start,
    sunday_end: parsed.sunday_end,
    timezone: parsed.timezone,
    base_version: parsed.base_version,
  };
  if (parsed.effective_from !== undefined) {
    body['effective_from'] = parsed.effective_from;
  }
  return http.request<WorkCalendarDto>('PUT', `/sla/calendars/${encodeURIComponent(String(id))}`, {
    body,
    ...(signal ? { signal } : {}),
  });
}

export function updateHolidays(
  http: Http,
  input: UpdateHolidaysInput,
  signal?: AbortSignal,
): Promise<WorkCalendarDto> {
  const parsed = updateHolidaysSchema.parse(input);
  const body: Record<string, unknown> = {
    calendar_id: parsed.calendar_id,
    base_version: parsed.base_version,
    holidays: parsed.holidays.map((h) => ({ date: h.date, name: h.name })),
  };
  if (parsed.effective_from !== undefined) {
    body['effective_from'] = parsed.effective_from;
  }
  return http.request<WorkCalendarDto>('PUT', '/sla/holidays', {
    body,
    ...(signal ? { signal } : {}),
  });
}
