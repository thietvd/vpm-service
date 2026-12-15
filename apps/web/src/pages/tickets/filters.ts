import type { TicketQuery, WidgetTarget } from '@vpm/api-client';
import { TICKET_STATUSES, TICKET_TYPE, type TicketStatus, type TicketType } from '@vpm/shared';

const STATUS_SET: ReadonlySet<string> = new Set(TICKET_STATUSES);

function parsePositiveInt(raw: string | null, max?: number): number | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return undefined;
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < 1) {
    return undefined;
  }
  if (max !== undefined && num > max) {
    return undefined;
  }
  return num;
}

function parseTicketType(raw: string | null): TicketType | undefined {
  const num = parsePositiveInt(raw);
  if (num === TICKET_TYPE.CORRECTIVE || num === TICKET_TYPE.PREVENTIVE) {
    return num;
  }
  return undefined;
}

function parseOvertime(raw: string | null): boolean | undefined {
  if (raw === 'true') {
    return true;
  }
  if (raw === 'false') {
    return false;
  }
  return undefined;
}

function parseTrimmed(raw: string | null): string | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseTicketQuery(search: URLSearchParams): TicketQuery {
  const query: TicketQuery = {};

  const seenStatuses = new Set<TicketStatus>();
  const statuses: TicketStatus[] = [];
  for (const raw of search.getAll('status')) {
    if (STATUS_SET.has(raw)) {
      const code = raw as TicketStatus;
      if (!seenStatuses.has(code)) {
        seenStatuses.add(code);
        statuses.push(code);
      }
    }
  }
  if (statuses.length > 0) {
    query.status = statuses;
  }

  const stationId = parsePositiveInt(search.get('station_id'));
  if (stationId !== undefined) {
    query.station_id = stationId;
  }

  const customerId = parsePositiveInt(search.get('customer_id'));
  if (customerId !== undefined) {
    query.customer_id = customerId;
  }

  const equipmentId = parsePositiveInt(search.get('equipment_id'));
  if (equipmentId !== undefined) {
    query.equipment_id = equipmentId;
  }

  const engineerId = parsePositiveInt(search.get('engineer_id'));
  if (engineerId !== undefined) {
    query.engineer_id = engineerId;
  }

  const ticketType = parseTicketType(search.get('ticket_type'));
  if (ticketType !== undefined) {
    query.ticket_type = ticketType;
  }

  const q = parseTrimmed(search.get('q'));
  if (q !== undefined) {
    query.q = q;
  }

  const overtime = parseOvertime(search.get('overtime'));
  if (overtime !== undefined) {
    query.overtime = overtime;
  }

  const callInFrom = parseTrimmed(search.get('call_in_from'));
  if (callInFrom !== undefined) {
    query.call_in_from = callInFrom;
  }

  const callInTo = parseTrimmed(search.get('call_in_to'));
  if (callInTo !== undefined) {
    query.call_in_to = callInTo;
  }

  const page = parsePositiveInt(search.get('page'));
  if (page !== undefined) {
    query.page = page;
  }

  const pageSize = parsePositiveInt(search.get('page_size'), 200);
  if (pageSize !== undefined) {
    query.page_size = pageSize;
  }

  return query;
}

export function toSearchParams(query: TicketQuery): URLSearchParams {
  const params = new URLSearchParams();

  if (query.status && query.status.length > 0) {
    const seen = new Set<TicketStatus>();
    for (const s of query.status) {
      if (STATUS_SET.has(s) && !seen.has(s)) {
        seen.add(s);
        params.append('status', s);
      }
    }
  }

  if (query.station_id !== undefined && query.station_id > 0) {
    params.set('station_id', String(query.station_id));
  }
  if (query.customer_id !== undefined && query.customer_id > 0) {
    params.set('customer_id', String(query.customer_id));
  }
  if (query.equipment_id !== undefined && query.equipment_id > 0) {
    params.set('equipment_id', String(query.equipment_id));
  }
  if (query.engineer_id !== undefined && query.engineer_id > 0) {
    params.set('engineer_id', String(query.engineer_id));
  }
  if (
    query.ticket_type === TICKET_TYPE.CORRECTIVE ||
    query.ticket_type === TICKET_TYPE.PREVENTIVE
  ) {
    params.set('ticket_type', String(query.ticket_type));
  }
  if (query.q !== undefined && query.q.trim().length > 0) {
    params.set('q', query.q.trim());
  }
  if (query.overtime === true) {
    params.set('overtime', 'true');
  } else if (query.overtime === false) {
    params.set('overtime', 'false');
  }
  if (query.call_in_from !== undefined && query.call_in_from.trim().length > 0) {
    params.set('call_in_from', query.call_in_from.trim());
  }
  if (query.call_in_to !== undefined && query.call_in_to.trim().length > 0) {
    params.set('call_in_to', query.call_in_to.trim());
  }
  if (query.page !== undefined && query.page > 1) {
    params.set('page', String(query.page));
  }
  if (query.page_size !== undefined && query.page_size >= 1 && query.page_size <= 200) {
    params.set('page_size', String(query.page_size));
  }

  return params;
}

export function buildWidgetTargetUrl(target: WidgetTarget): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(target.query)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        params.append(key, item);
      }
    } else {
      params.set(key, value);
    }
  }
  const qs = params.toString();
  return qs.length > 0 ? `${target.path}?${qs}` : target.path;
}
