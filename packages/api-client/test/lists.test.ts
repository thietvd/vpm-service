import type {
  BranchDto,
  CustomerDto,
  EquipmentListItemDto,
  ListCustomersQuery,
  ListEquipmentQuery,
  Page,
  SlaLevelDto,
} from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  createHttp,
  listBranches,
  listCustomers,
  listEquipment,
  listSlaLevels,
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

const FIXED_ISO = '2026-12-14T15:00:00+07:00';

describe('M2, M3, M4 list endpoints (@vpm/api-client)', () => {
  it('listCustomers sends path, query including active=false, and AbortSignal, returning Page<CustomerDto>', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const payload: Page<CustomerDto> = {
      total: 2,
      items: [
        {
          id: 1,
          name: 'Ngân hàng A',
          alias: 'NHA',
          register_address: 'Số 01 Đường Mẫu',
          email: 'contact@example.com',
          level: 'VIP',
          active: false,
          version: 1,
          created_at: FIXED_ISO,
          updated_at: FIXED_ISO,
        },
        {
          id: 2,
          name: 'Ngân hàng Null',
          alias: null,
          register_address: 'Số 02 Đường Mẫu',
          email: null,
          level: null,
          active: false,
          version: 1,
          created_at: FIXED_ISO,
          updated_at: FIXED_ISO,
        },
      ],
    };

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(payload));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const controller = new AbortController();
    const query: Partial<ListCustomersQuery> = {
      q: '001',
      active: false,
      page: 2,
      page_size: 25,
    };

    const res: Page<CustomerDto> = await listCustomers(http, query, controller.signal);

    expect(res).toEqual(payload);
    expect(calls).toHaveLength(1);
    const parsed = new URL(calls[0]!.url);
    expect(parsed.pathname).toBe('/api/v1/customers');
    expect(parsed.searchParams.get('q')).toBe('001');
    expect(parsed.searchParams.get('active')).toBe('false');
    expect(parsed.searchParams.get('page')).toBe('2');
    expect(parsed.searchParams.get('page_size')).toBe('25');
    expect(calls[0]?.init?.method).toBe('GET');
    expect(calls[0]?.init?.signal).toBe(controller.signal);

    await listCustomers(http);
    expect(calls[1]?.url).toBe('http://localhost/api/v1/customers');
  });

  it('listBranches sends customer id path and AbortSignal, returning BranchDto[]', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const payload: BranchDto[] = [
      {
        id: 10,
        customer_id: 7,
        name: 'Chi nhánh Mẫu',
        address: null,
        type: null,
        cit_company: null,
        latitude: null,
        longitude: null,
        version: 1,
        created_at: FIXED_ISO,
        updated_at: FIXED_ISO,
      },
    ];

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(payload));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const controller = new AbortController();

    const res: BranchDto[] = await listBranches(http, 7, controller.signal);

    expect(res).toEqual(payload);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://localhost/api/v1/customers/7/branches');
    expect(calls[0]?.init?.method).toBe('GET');
    expect(calls[0]?.init?.signal).toBe(controller.signal);
  });

  it('listEquipment sends all 13 filters including false flags, leading-zero codes, pagination, and AbortSignal', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const payload: Page<EquipmentListItemDto> = {
      total: 1,
      items: [
        {
          id: 99,
          serial_no: '00099',
          terminal_no: '00007',
          equipment_type: 'ATM',
          equipment_line: 'ATM_LINE',
          model: null,
          manufacturer: null,
          distributor: null,
          customer_id: 2,
          customer: { id: 2, name: 'Ngân hàng B' },
          branch_id: null,
          branch: null,
          station_id: 1,
          station: { id: 1, name: 'Trạm Miền Bắc' },
          equipment_status: 'IN_USE',
          service_status: 'IN_SERVICE',
          sla_level_id: null,
          sla_level: null,
          contract_no: '0045',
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
          has_bios_password: false,
          module_count: 0,
          version: 1,
          created_at: FIXED_ISO,
          updated_at: FIXED_ISO,
        },
      ],
    };

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(payload));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const controller = new AbortController();
    const query: Partial<ListEquipmentQuery> = {
      serial_no: '00099',
      terminal_no: '00007',
      equipment_type: 'ATM',
      equipment_line: 'ATM_LINE',
      station_id: 1,
      customer_id: 2,
      branch_id: 3,
      equipment_status: 'IN_USE',
      service_status: 'IN_SERVICE',
      has_modules: false,
      sla_level_id: 4,
      has_sla: false,
      contract_no: '0045',
      page: 3,
      page_size: 50,
    };

    const res: Page<EquipmentListItemDto> = await listEquipment(http, query, controller.signal);

    expect(res).toEqual(payload);
    expect(calls).toHaveLength(1);
    const parsed = new URL(calls[0]!.url);
    expect(parsed.pathname).toBe('/api/v1/equipment');
    expect(parsed.searchParams.get('serial_no')).toBe('00099');
    expect(parsed.searchParams.get('terminal_no')).toBe('00007');
    expect(parsed.searchParams.get('equipment_type')).toBe('ATM');
    expect(parsed.searchParams.get('equipment_line')).toBe('ATM_LINE');
    expect(parsed.searchParams.get('station_id')).toBe('1');
    expect(parsed.searchParams.get('customer_id')).toBe('2');
    expect(parsed.searchParams.get('branch_id')).toBe('3');
    expect(parsed.searchParams.get('equipment_status')).toBe('IN_USE');
    expect(parsed.searchParams.get('service_status')).toBe('IN_SERVICE');
    expect(parsed.searchParams.get('has_modules')).toBe('false');
    expect(parsed.searchParams.get('sla_level_id')).toBe('4');
    expect(parsed.searchParams.get('has_sla')).toBe('false');
    expect(parsed.searchParams.get('contract_no')).toBe('0045');
    expect(parsed.searchParams.get('page')).toBe('3');
    expect(parsed.searchParams.get('page_size')).toBe('50');
    expect(calls[0]?.init?.method).toBe('GET');
    expect(calls[0]?.init?.signal).toBe(controller.signal);

    await listEquipment(http);
    expect(calls[1]?.url).toBe('http://localhost/api/v1/equipment');
  });

  it('listSlaLevels sends path and AbortSignal, returning SlaLevelDto[] with nullable commitments', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const payload: SlaLevelDto[] = [
      {
        id: 1,
        name: 'Service Level A',
        active: true,
        commitments: {
          without_part: {
            id: 1,
            sla_level_id: 1,
            with_part: false,
            response_hours: 1,
            handling_hours: 3,
            tat_hours: 4,
            early_arrival_warn_minutes: null,
            version: 1,
            created_at: FIXED_ISO,
            updated_at: FIXED_ISO,
          },
          with_part: null,
        },
        created_at: FIXED_ISO,
        updated_at: FIXED_ISO,
      },
      {
        id: 2,
        name: 'Service Level Unconfigured',
        active: false,
        commitments: {
          without_part: null,
          with_part: null,
        },
        created_at: FIXED_ISO,
        updated_at: FIXED_ISO,
      },
    ];

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(payload));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const controller = new AbortController();

    const res: SlaLevelDto[] = await listSlaLevels(http, controller.signal);

    expect(res).toEqual(payload);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://localhost/api/v1/sla/levels');
    expect(calls[0]?.init?.method).toBe('GET');
    expect(calls[0]?.init?.signal).toBe(controller.signal);
  });
});
