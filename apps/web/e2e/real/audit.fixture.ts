import { randomBytes } from 'node:crypto';
import type {
  ContactDto,
  CreateUserResponse,
  CustomerDto,
  EquipmentDetailDto,
  StationDto,
} from '@vpm/shared';
import type { APIResponse, Browser, BrowserContext } from '@playwright/test';
import type { HttpMethod } from '@vpm/api-client';
import { expect, WEB_ORIGIN, type ApiCallOptions, type RealSession } from './fixture';

type ApiCallFn = (
  session: RealSession,
  method: HttpMethod,
  path: string,
  options?: ApiCallOptions,
) => Promise<APIResponse>;

type LoginSessionFn = (
  context: BrowserContext,
  input: { username: string; password: string },
  clientType?: 'WEB' | 'APP',
) => Promise<RealSession>;

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildStoredZip(entries: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.from(entry.content, 'utf8');
    const crc = crc32(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function colLetters(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function buildMinimalTextXlsx(rows: readonly (readonly string[])[]): Buffer {
  const sheetRowsXml = rows
    .map((row, rowIdx) => {
      const cellsXml = row
        .map((cell, colIdx) => {
          const ref = `${colLetters(colIdx)}${rowIdx + 1}`;
          return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(cell)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rowIdx + 1}">${cellsXml}</row>`;
    })
    .join('');

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Sheet1" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;

  const sheet1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${sheetRowsXml}</sheetData>
</worksheet>`;

  return buildStoredZip([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'xl/workbook.xml', content: workbook },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRels },
    { name: 'xl/worksheets/sheet1.xml', content: sheet1 },
  ]);
}

export async function createStation(
  apiCall: ApiCallFn,
  adminSession: RealSession,
  input: { name: string; type: 'OPT' | 'BRANCH'; parent_id: number | null },
): Promise<StationDto> {
  const res = await apiCall(adminSession, 'POST', '/stations', {
    data: {
      name: input.name,
      type: input.type,
      parent_id: input.parent_id,
      province: 'Ha Noi',
      city: 'Ha Noi',
      active: true,
    },
  });
  expect(res.status(), `POST /stations (${input.name}) failed`).toBe(201);
  return (await res.json()) as StationDto;
}

export async function createCustomer(
  apiCall: ApiCallFn,
  adminSession: RealSession,
  name: string,
): Promise<CustomerDto> {
  const res = await apiCall(adminSession, 'POST', '/customers', {
    data: {
      name,
      alias: null,
      register_address: 'So 1 Duong Mau, Ha Noi',
      email: 'bank.audit@example.com',
      level: 'VIP',
      active: true,
    },
  });
  expect(res.status(), `POST /customers (${name}) failed`).toBe(201);
  return (await res.json()) as CustomerDto;
}

export async function createContact(
  apiCall: ApiCallFn,
  adminSession: RealSession,
  customerId: number,
  name: string,
): Promise<ContactDto> {
  const res = await apiCall(adminSession, 'POST', `/customers/${customerId}/contacts`, {
    data: {
      name,
      gender: 'MALE',
      title: 'Officer',
      duty: 'Branch',
      office_phone: null,
      mobile_phone: '0900000111',
      home_phone: null,
      email: 'contact.audit@example.com',
    },
  });
  expect(res.status(), `POST /customers/${customerId}/contacts failed`).toBe(201);
  return (await res.json()) as ContactDto;
}

export async function createEquipment(
  apiCall: ApiCallFn,
  adminSession: RealSession,
  input: {
    serial_no: string;
    customer_id: number;
    station_id: number;
    list_price?: number;
    bios_password?: string;
  },
): Promise<EquipmentDetailDto> {
  const res = await apiCall(adminSession, 'POST', '/equipment', {
    data: {
      serial_no: input.serial_no,
      terminal_no: null,
      equipment_type: 'CM200',
      model: 'CM200-Audit',
      manufacturer: 'Vendor A',
      distributor: null,
      customer_id: input.customer_id,
      branch_id: null,
      station_id: input.station_id,
      equipment_status: 'IN_USE',
      service_status: 'IN_SERVICE',
      sla_level_id: null,
      contract_no: null,
      note: 'Audit e2e equipment',
      ...(input.list_price !== undefined
        ? {
            list_price: input.list_price,
            sales_price: input.list_price + 1000,
            settlement_price: input.list_price - 500,
            cost_price: input.list_price - 1000,
          }
        : {}),
      ...(input.bios_password !== undefined ? { bios_password: input.bios_password } : {}),
    },
  });
  expect(res.status(), `POST /equipment (${input.serial_no}) failed`).toBe(201);
  return (await res.json()) as EquipmentDetailDto;
}

export async function createAndLoginRoleUser(
  browser: Browser,
  apiCall: ApiCallFn,
  loginSession: LoginSessionFn,
  adminSession: RealSession,
  opts: {
    username: string;
    fullName: string;
    roleCodes: string[];
    stationIds: number[];
    allStations?: boolean;
  },
): Promise<{ session: RealSession; userId: number }> {
  const createRes = await apiCall(adminSession, 'POST', '/users', {
    data: {
      username: opts.username,
      full_name: opts.fullName,
      email: 'role.user@example.com',
      phone: '0900000123',
      locale: 'vi',
      role_codes: opts.roleCodes,
      station_ids: opts.stationIds,
      all_stations: opts.allStations ?? false,
    },
  });
  expect(createRes.status(), `POST /users (${opts.username}) failed`).toBe(201);
  const created = (await createRes.json()) as CreateUserResponse;

  const ctx = await browser.newContext({ baseURL: WEB_ORIGIN });
  const initialSession = await loginSession(ctx, {
    username: created.user.username,
    password: created.temp_password,
  });

  const nextPassword = `AuditPass!${randomBytes(8).toString('hex')}`;
  const changeRes = await apiCall(initialSession, 'POST', '/auth/password', {
    data: {
      current_password: created.temp_password,
      new_password: nextPassword,
    },
  });
  expect(changeRes.status(), `POST /auth/password (${opts.username}) failed`).toBe(204);

  const meRes = await apiCall(initialSession, 'GET', '/me');
  expect(meRes.status(), `GET /me (${opts.username}) failed`).toBe(200);
  const me = (await meRes.json()) as RealSession['me'];
  expect(me.must_change_password).toBe(false);

  return {
    session: { context: ctx, me },
    userId: created.user.id,
  };
}
