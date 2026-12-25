import type { ListEquipmentQuery, LookupEquipmentQuery } from '@vpm/shared';
import { describe, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import {
  createHttp,
  listEquipment,
  lookupEquipment,
  toEquipmentExportQuery,
} from '../src/index.js';

interface CapturedCall {
  url: URL;
  init: RequestInit | undefined;
}

function setup(body: unknown) {
  const captured: CapturedCall[] = [];
  const fetchImpl = vi.fn<typeof fetch>((input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    captured.push({ url: new URL(href), init });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });
  return { http: createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl }), captured };
}

function onlyCall(captured: readonly CapturedCall[]): CapturedCall {
  expectSafe(captured.length === 1, 'Phải có đúng một yêu cầu');
  return captured[0]!;
}

const EMPTY_PAGE = { items: [], total: 0 };

/** Đủ 13 lọc, hai cờ `false`, một mã có khoảng trắng biên. Đóng băng để bắt việc sửa đối số. */
const FULL_QUERY: Readonly<Partial<ListEquipmentQuery>> = Object.freeze({
  serial_no: ' 00099 ',
  terminal_no: '00007',
  equipment_type: 'I60XL',
  equipment_line: 'VTM',
  station_id: 1,
  customer_id: 20,
  branch_id: 31,
  equipment_status: 'IN_USE',
  service_status: 'IN_SERVICE',
  has_modules: false,
  sla_level_id: 4,
  has_sla: false,
  contract_no: '0045',
  page: 2,
  page_size: 50,
});

const FILTER_NAMES = [
  'serial_no',
  'terminal_no',
  'equipment_type',
  'equipment_line',
  'station_id',
  'customer_id',
  'branch_id',
  'equipment_status',
  'service_status',
  'has_modules',
  'sla_level_id',
  'has_sla',
  'contract_no',
];

describe('toEquipmentExportQuery', () => {
  it('12-C1: đủ giá trị thì có đúng 13 tên khóa, không có page và page_size', () => {
    expectExactIdSet(
      Object.keys(toEquipmentExportQuery(FULL_QUERY)),
      FILTER_NAMES,
      'Tên khóa của bộ lọc xuất',
    );
  });

  it('12-C1: hai cờ false được giữ nguyên là false', () => {
    const result = toEquipmentExportQuery(FULL_QUERY);
    expectSafe(
      result.has_sla === false && result.has_modules === false,
      'Hai cờ phải còn và là false',
    );
  });

  it('12-C1: chuỗi giữ nguyên dạng, kể cả khoảng trắng biên và số 0 ở đầu', () => {
    const result = toEquipmentExportQuery(FULL_QUERY);
    expectSafe(result.serial_no === ' 00099 ', 'Số S/N phải giữ nguyên dạng');
    expectSafe(
      result.terminal_no === '00007' && result.contract_no === '0045',
      'Terminal No. và số hợp đồng phải giữ nguyên dạng',
    );
  });

  it('12-C1: khóa có giá trị undefined thì không có mặt', () => {
    const result = toEquipmentExportQuery(
      Object.freeze({ equipment_status: undefined, station_id: 1, page: 2 }),
    );
    expectExactIdSet(Object.keys(result), ['station_id'], 'Khóa undefined phải bị bỏ');
  });

  it('12-C1: trả đối tượng mới, đối số không đổi', () => {
    const input: Partial<ListEquipmentQuery> = { serial_no: ' 00099 ', has_sla: false, page: 2 };
    const result: object = toEquipmentExportQuery(input);
    expectSafe(result !== input, 'Phải trả đối tượng mới');
    expectExactIdSet(Object.keys(input), ['serial_no', 'has_sla', 'page'], 'Khóa của đối số');
    expectSafe(
      input.serial_no === ' 00099 ' && input.has_sla === false && input.page === 2,
      'Giá trị của đối số không được đổi',
    );
  });
});

describe('listEquipment', () => {
  it('12-C2: query danh sách sau khi bỏ page, page_size bằng query của toEquipmentExportQuery', async () => {
    const { http, captured } = setup(EMPTY_PAGE);
    await listEquipment(http, FULL_QUERY);
    const sent = onlyCall(captured).url.searchParams;
    expectSafe(
      sent.get('page') === '2' && sent.get('page_size') === '50',
      'Danh sách phải gửi trang và cỡ trang',
    );
    sent.delete('page');
    sent.delete('page_size');

    const exported = new URLSearchParams(
      Object.entries(toEquipmentExportQuery(FULL_QUERY)).map(([key, value]) => [
        key,
        String(value),
      ]),
    );
    expectExactIdSet([...sent.keys()], [...exported.keys()], 'Tên tham số của danh sách và xuất');
    expectSafe(
      [...exported].every(([key, value]) => sent.get(key) === value),
      'Giá trị tham số của danh sách và xuất phải giống nhau',
    );
  });

  it('12-C2: [Hồi quy] không có query thì không gửi tham số nào', async () => {
    const { http, captured } = setup(EMPTY_PAGE);
    await listEquipment(http);
    expectSafe(onlyCall(captured).url.search === '', 'Không được gửi tham số');
  });
});

describe('lookupEquipment', () => {
  const NOT_FOUND = { result: 'KHONG_TIM_THAY', items: [] };
  const lookup = async (query: LookupEquipmentQuery, signal?: AbortSignal) => {
    const { http, captured } = setup(NOT_FOUND);
    const response = await lookupEquipment(http, query, signal);
    return { response, call: onlyCall(captured) };
  };

  it('12-C3: gọi GET /equipment/lookup với đúng hai tham số và trả thân phản hồi', async () => {
    const { response, call } = await lookup({ no_type: 1, code: 'MA-1' });
    expectSafe(
      call.init?.method === 'GET' && call.url.pathname === '/api/v1/equipment/lookup',
      'Phải gửi đúng phương thức và địa chỉ',
    );
    expectExactIdSet([...call.url.searchParams.keys()], ['no_type', 'code'], 'Tham số tra mã');
    expectSafe(call.url.searchParams.get('no_type') === '1', 'Loại mã phải là 1');
    expectSafe(
      response.result === 'KHONG_TIM_THAY' && response.items.length === 0,
      'Phải trả thân phản hồi',
    );
  });

  it('12-C3: mã gửi nguyên khoảng trắng biên', async () => {
    const { call } = await lookup({ no_type: 1, code: '  00123 ' });
    expectSafe(
      call.url.searchParams.get('code') === '  00123 ',
      'Mã phải giữ nguyên khoảng trắng biên',
    );
  });

  it('12-C3: mã giữ số 0 ở đầu', async () => {
    const { call } = await lookup({ no_type: 2, code: '00123' });
    expectSafe(call.url.searchParams.get('code') === '00123', 'Mã phải giữ số 0 ở đầu');
  });

  it('12-C3: mã rỗng vẫn gửi tham số code', async () => {
    const { call } = await lookup({ no_type: 1, code: '' });
    expectSafe(call.url.searchParams.get('code') === '', 'Mã rỗng vẫn phải gửi code=');
  });

  it('12-C3: chuyển signal', async () => {
    const { signal } = new AbortController();
    const { call } = await lookup({ no_type: 1, code: 'MA-1' }, signal);
    expectSafe(call.init?.signal === signal, 'Phải chuyển đúng signal');
  });
});
