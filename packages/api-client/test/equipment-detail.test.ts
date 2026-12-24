import type { CreateEquipmentInput, UpdateEquipmentInput } from '@vpm/shared';
import { describe, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import {
  createEquipment,
  createHttp,
  getEquipment,
  getEquipmentBiosPassword,
  getEquipmentLog,
  getEquipmentModules,
  getEquipmentTickets,
  updateEquipment,
  updateEquipmentContacts,
  type Http,
} from '../src/index.js';

interface CapturedCall {
  url: URL;
  init: RequestInit | undefined;
}

function setup(body: unknown = {}) {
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

function bodyOf(call: CapturedCall): Record<string, unknown> {
  const raw = call.init?.body;
  if (typeof raw !== 'string') throw new Error('Yêu cầu phải có thân JSON');
  return JSON.parse(raw) as Record<string, unknown>;
}

const CREATE_INPUT: CreateEquipmentInput = {
  serial_no: 'SN-01',
  terminal_no: null,
  equipment_type: 'I60XL',
  model: null,
  manufacturer: null,
  distributor: null,
  customer_id: 20,
  branch_id: null,
  station_id: 1,
  equipment_status: null,
  service_status: null,
  sla_level_id: null,
  contract_no: null,
  install_date: null,
  service_date: null,
  relocation_date: null,
  manufacture_date: null,
  ship_date: null,
  warranty_start: null,
  warranty_end: null,
  software_version: null,
  firmware_version: null,
  os: null,
  os_version: null,
  note: null,
};
const UPDATE_INPUT: UpdateEquipmentInput = { ...CREATE_INPUT, base_version: 3 };
const PAGE_QUERY = { page: 2, page_size: 20 };

/** `query` là chuỗi sau dấu hỏi, viết thẳng. */
const CALLS: readonly {
  name: string;
  method: string;
  path: string;
  query: string;
  run: (http: Http) => Promise<unknown>;
}[] = [
  {
    name: 'getEquipment',
    method: 'GET',
    path: '/api/v1/equipment/101',
    query: '',
    run: (http) => getEquipment(http, 101),
  },
  {
    name: 'getEquipmentModules',
    method: 'GET',
    path: '/api/v1/equipment/101/modules',
    query: '',
    run: (http) => getEquipmentModules(http, 101),
  },
  {
    name: 'getEquipmentTickets',
    method: 'GET',
    path: '/api/v1/equipment/101/tickets',
    query: '?page=2&page_size=20',
    run: (http) => getEquipmentTickets(http, 101, PAGE_QUERY),
  },
  {
    name: 'getEquipmentLog',
    method: 'GET',
    path: '/api/v1/equipment/101/log',
    query: '?page=2&page_size=20',
    run: (http) => getEquipmentLog(http, 101, PAGE_QUERY),
  },
  {
    name: 'getEquipmentBiosPassword',
    method: 'GET',
    path: '/api/v1/equipment/101/bios-password',
    query: '',
    run: (http) => getEquipmentBiosPassword(http, 101),
  },
  {
    name: 'createEquipment',
    method: 'POST',
    path: '/api/v1/equipment',
    query: '',
    run: (http) => createEquipment(http, CREATE_INPUT),
  },
  {
    name: 'updateEquipment',
    method: 'PUT',
    path: '/api/v1/equipment/101',
    query: '',
    run: (http) => updateEquipment(http, 101, UPDATE_INPUT),
  },
  {
    name: 'updateEquipmentContacts',
    method: 'PUT',
    path: '/api/v1/equipment/101/contacts',
    query: '',
    run: (http) =>
      updateEquipmentContacts(http, 101, { contact_ids: [51, 52], base_contact_ids: [51] }),
  },
];

const SIGNAL_CALLS: readonly [string, (http: Http, signal: AbortSignal) => Promise<unknown>][] = [
  ['getEquipment', (http, signal) => getEquipment(http, 101, signal)],
  ['getEquipmentModules', (http, signal) => getEquipmentModules(http, 101, signal)],
  ['getEquipmentTickets', (http, signal) => getEquipmentTickets(http, 101, PAGE_QUERY, signal)],
  ['getEquipmentLog', (http, signal) => getEquipmentLog(http, 101, PAGE_QUERY, signal)],
];

describe('equipment-detail (EQ-02)', () => {
  it.each(CALLS)(
    '13-C1: $name gửi đúng phương thức, đường dẫn, query và trả thân phản hồi',
    async ({ method, path, query, run }) => {
      const { http, captured } = setup({ marker: 7 });
      const response = (await run(http)) as { marker?: number };
      const call = onlyCall(captured);
      expectSafe(call.init?.method === method, 'Phải đúng phương thức');
      expectSafe(call.url.pathname === path, 'Phải đúng đường dẫn');
      expectSafe(call.url.search === query, 'Phải đúng query');
      expectSafe(response.marker === 7, 'Phải trả thân phản hồi');
    },
  );

  it.each(SIGNAL_CALLS)('13-C1: %s chuyển signal', async (_name, run) => {
    const { http, captured } = setup();
    const { signal } = new AbortController();
    await run(http, signal);
    expectSafe(onlyCall(captured).init?.signal === signal, 'Phải chuyển đúng signal');
  });

  it('13-C1: updateEquipment gửi thân đã chuẩn hóa, giữ base_version', async () => {
    const { http, captured } = setup();
    await updateEquipment(http, 101, {
      ...UPDATE_INPUT,
      serial_no: '  SN-01  ',
      terminal_no: '   ',
    });
    const body = bodyOf(onlyCall(captured));
    expectSafe(body['serial_no'] === 'SN-01', 'S/N phải được cắt khoảng trắng');
    expectSafe(body['terminal_no'] === null, 'Terminal No. trống phải thành null');
    expectSafe(body['base_version'] === 3, 'Phải giữ base_version');
  });

  it('13-C1: hai hàm ghi máy không tự thêm khóa giá hay BIOS khi đầu vào không có', async () => {
    const created = setup();
    await createEquipment(created.http, CREATE_INPUT);
    expectExactIdSet(
      Object.keys(bodyOf(onlyCall(created.captured))),
      Object.keys(CREATE_INPUT),
      'Khóa trong thân tạo máy',
    );
    const updated = setup();
    await updateEquipment(updated.http, 101, UPDATE_INPUT);
    expectExactIdSet(
      Object.keys(bodyOf(onlyCall(updated.captured))),
      Object.keys(UPDATE_INPUT),
      'Khóa trong thân sửa máy',
    );
  });

  it('13-C1: BIOS gửi nguyên văn, null vẫn còn khóa', async () => {
    const kept = setup();
    await updateEquipment(kept.http, 101, { ...UPDATE_INPUT, bios_password: ' x ' });
    expectSafe(
      bodyOf(onlyCall(kept.captured))['bios_password'] === ' x ',
      'Khoảng trắng hai đầu phải còn',
    );
    const cleared = setup();
    await updateEquipment(cleared.http, 101, { ...UPDATE_INPUT, bios_password: null });
    expectSafe(
      bodyOf(onlyCall(cleared.captured))['bios_password'] === null,
      'Lệnh xóa phải gửi null',
    );
  });

  it('13-C1: updateEquipmentContacts gửi đúng hai tập id', async () => {
    const { http, captured } = setup([]);
    await updateEquipmentContacts(http, 101, { contact_ids: [51, 52], base_contact_ids: [51] });
    expectSafe(
      onlyCall(captured).init?.body === '{"contact_ids":[51,52],"base_contact_ids":[51]}',
      'Thân phải đúng hai tập id',
    );
  });

  it('13-C1: updateEquipment với khóa dư equipment_line thì ném lỗi, 0 yêu cầu', async () => {
    const { http, captured } = setup();
    let rejectedBy = '';
    try {
      await updateEquipment(http, 101, {
        ...UPDATE_INPUT,
        equipment_line: 'VTM',
      } as UpdateEquipmentInput);
    } catch (error) {
      rejectedBy = error instanceof Error ? error.name : '';
    }
    expectSafe(captured.length === 0, 'Không được gửi yêu cầu nào');
    expectSafe(rejectedBy === 'ZodError', 'Khóa dư phải bị lược đồ chặn');
  });
});
