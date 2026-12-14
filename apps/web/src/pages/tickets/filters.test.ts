import { TICKET_TYPE } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { parseTicketQuery, toSearchParams } from './filters';

describe('ticket URL filter serialization', () => {
  it('parses repeated status, overtime=false, hidden widget keys, page, and page_size', () => {
    const sp = new URLSearchParams(
      'status=NEW&status=SOLVED&status=INVALID&station_id=1&customer_id=2&equipment_id=3&engineer_id=4&ticket_type=1&q=%20VTM-001%20&overtime=false&call_in_from=2026-12-14T00:00:00%2B07:00&call_in_to=2026-12-14T23:59:59%2B07:00&page=2&page_size=5',
    );
    const parsed = parseTicketQuery(sp);
    expect(parsed).toEqual({
      status: ['NEW', 'SOLVED'],
      station_id: 1,
      customer_id: 2,
      equipment_id: 3,
      engineer_id: 4,
      ticket_type: TICKET_TYPE.CORRECTIVE,
      q: 'VTM-001',
      overtime: false,
      call_in_from: '2026-12-14T00:00:00+07:00',
      call_in_to: '2026-12-14T23:59:59+07:00',
      page: 2,
      page_size: 5,
    });
  });

  it('round-trips repeated status and overtime=false via toSearchParams', () => {
    const params = toSearchParams({
      status: ['NEW', 'ASSIGN'],
      overtime: false,
      equipment_id: 1,
      ticket_type: TICKET_TYPE.CORRECTIVE,
      call_in_from: '2026-12-14T00:00:00+07:00',
      call_in_to: '2026-12-14T23:59:59+07:00',
      page: 2,
      page_size: 5,
    });

    expect(params.getAll('status')).toEqual(['NEW', 'ASSIGN']);
    expect(params.get('overtime')).toBe('false');
    expect(params.get('equipment_id')).toBe('1');
    expect(params.get('ticket_type')).toBe('1');
    expect(params.get('page')).toBe('2');
    expect(params.get('page_size')).toBe('5');
    expect(parseTicketQuery(params)).toEqual({
      status: ['NEW', 'ASSIGN'],
      overtime: false,
      equipment_id: 1,
      ticket_type: TICKET_TYPE.CORRECTIVE,
      call_in_from: '2026-12-14T00:00:00+07:00',
      call_in_to: '2026-12-14T23:59:59+07:00',
      page: 2,
      page_size: 5,
    });
  });

  it('ignores invalid numeric values and omits undefined fields', () => {
    const sp = new URLSearchParams(
      'station_id=abc&page=0&page_size=500&overtime=maybe&ticket_type=9',
    );
    expect(parseTicketQuery(sp)).toEqual({});

    const empty = toSearchParams({ status: [], q: '   ', overtime: undefined });
    expect(empty.toString()).toBe('');
  });
});
