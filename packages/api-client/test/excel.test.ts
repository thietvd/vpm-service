import type { ImportResult } from '@vpm/shared';
import { describe, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import {
  createHttp,
  downloadImportTemplate,
  exportEquipment,
  importContacts,
  importEquipment,
  importModules,
  type ImportEquipmentInput,
} from '../src/index.js';

const BYTES = new Uint8Array([80, 75, 3, 4, 0, 255]);
const RESULT: ImportResult = {
  total_rows: 2,
  valid_rows: 1,
  imported_rows: 0,
  created: 0,
  updated: 0,
  branches_created: [],
  errors: [],
  warnings: [],
};

interface CapturedCall {
  url: URL;
  init: RequestInit | undefined;
}

function setup(respond: () => Response) {
  const captured: CapturedCall[] = [];
  const http = createHttp({
    baseUrl: 'http://localhost/api/v1',
    fetchImpl: (input, init) => {
      const href =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      captured.push({ url: new URL(href), init });
      return Promise.resolve(respond());
    },
  });
  const onlyCall = (): CapturedCall => {
    expectSafe(captured.length === 1, 'Phải có đúng một yêu cầu');
    return captured[0]!;
  };
  return { http, onlyCall };
}
const setupImport = () => setup(() => Response.json(RESULT));
const setupDownload = () => setup(() => new Response(BYTES));

/** Biểu mẫu đã gửi. Thân không phải FormData thì trả biểu mẫu rỗng để ca đỏ ở khẳng định. */
const formOf = ({ init }: CapturedCall): FormData =>
  init?.body instanceof FormData ? init.body : new FormData();

const isBytes = async (file: Blob): Promise<boolean> => {
  const actual = new Uint8Array(await file.arrayBuffer());
  return actual.length === BYTES.length && actual.every((byte, i) => byte === BYTES[i]);
};

const isPostTo = ({ url, init }: CapturedCall, path: string): boolean =>
  init?.method === 'POST' && url.pathname === `/api/v1${path}` && url.search === '';

async function hasUploadedFile(form: FormData): Promise<boolean> {
  const file = form.get('file');
  return file instanceof File && file.name === 'may-mau.xlsx' && (await isBytes(file));
}

const INPUT: ImportEquipmentInput = {
  file: new Blob([BYTES]),
  fileName: 'may-mau.xlsx',
  mode: 'VALID_ONLY',
  dryRun: true,
  createMissingBranches: true,
};

/** Hai loại không có tùy chọn tạo chi nhánh. */
const OTHER_KINDS = [
  { name: 'importModules', send: importModules, path: '/equipment/import-modules' },
  { name: 'importContacts', send: importContacts, path: '/equipment/import-contacts' },
];
const ALL_KINDS = [
  { name: 'importEquipment', send: importEquipment, path: '/equipment/import' },
  ...OTHER_KINDS,
];

describe('nhập Excel', () => {
  it.each([
    [true, 'true'],
    [false, 'false'],
  ])(
    '14-C1: importEquipment gửi đúng bốn khóa, tạo chi nhánh là %s',
    async (createMissingBranches, wanted) => {
      const { http, onlyCall } = setupImport();
      const result = await importEquipment(http, { ...INPUT, createMissingBranches });
      const call = onlyCall();
      const form = formOf(call);
      expectSafe(isPostTo(call, '/equipment/import'), 'Phải POST đúng địa chỉ');
      expectExactIdSet(
        [...form.keys()],
        ['mode', 'dry_run', 'create_missing_branches', 'file'],
        'Khóa của biểu mẫu thiết bị',
      );
      expectSafe(
        form.get('create_missing_branches') === wanted,
        'Tùy chọn tạo chi nhánh phải là chuỗi đúng giá trị',
      );
      expectSafe(
        form.get('mode') === 'VALID_ONLY' && form.get('dry_run') === 'true',
        'Chế độ và cờ chạy thử phải đúng',
      );
      expectSafe(await hasUploadedFile(form), 'Tệp phải giữ đúng tên và từng byte');
      expectSafe(
        result.total_rows === 2 && result.valid_rows === 1,
        'Phải trả thân phản hồi của máy chủ',
      );
    },
  );

  it.each(OTHER_KINDS)(
    '14-C2: $name gửi đúng ba khóa, kể cả khi đối tượng thừa tùy chọn chi nhánh',
    async ({ send, path }) => {
      const { http, onlyCall } = setupImport();
      await send(http, INPUT);
      const call = onlyCall();
      const form = formOf(call);
      expectSafe(isPostTo(call, path), 'Phải POST đúng địa chỉ');
      expectExactIdSet([...form.keys()], ['mode', 'dry_run', 'file'], 'Khóa của biểu mẫu');
      expectSafe(
        form.get('mode') === 'VALID_ONLY' && form.get('dry_run') === 'true',
        'Chế độ và cờ chạy thử phải đúng',
      );
      expectSafe(await hasUploadedFile(form), 'Tệp phải giữ đúng tên và từng byte');
    },
  );

  it.each(ALL_KINDS)('14-C3: $name nhập thật thì gửi dry_run là false', async ({ send }) => {
    const { http, onlyCall } = setupImport();
    await send(http, { ...INPUT, mode: 'ALL_OR_NOTHING', dryRun: false });
    const form = formOf(onlyCall());
    expectSafe(form.get('dry_run') === 'false', 'Cờ chạy thử phải là chuỗi false');
    expectSafe(form.get('mode') === 'ALL_OR_NOTHING', 'Chế độ phải đúng');
  });

  it.each(ALL_KINDS)('14-C3: [Ca thêm] $name chuyển signal', async ({ send }) => {
    const { http, onlyCall } = setupImport();
    const { signal } = new AbortController();
    await send(http, INPUT, signal);
    expectSafe(onlyCall().init?.signal === signal, 'Phải chuyển đúng signal');
  });
});

describe('tải tệp Excel', () => {
  it('14-C4: exportEquipment gửi đúng các khóa nhận được, giữ has_sla là false', async () => {
    const { http, onlyCall } = setupDownload();
    const { signal } = new AbortController();
    const file = await exportEquipment(
      http,
      { serial_no: '00099', station_id: 1, has_sla: false },
      signal,
    ).catch(() => null);
    const { url, init } = onlyCall();
    expectSafe(
      init?.method === 'GET' && url.pathname === '/api/v1/equipment/export',
      'Phải GET đúng địa chỉ',
    );
    expectExactIdSet(
      [...url.searchParams.keys()],
      ['serial_no', 'station_id', 'has_sla'],
      'Tham số xuất',
    );
    expectSafe(
      url.searchParams.get('has_sla') === 'false' &&
        url.searchParams.get('station_id') === '1' &&
        url.searchParams.get('serial_no') === '00099',
      'Giá trị tham số xuất phải giữ nguyên',
    );
    expectSafe(init?.signal === signal, 'Phải chuyển đúng signal');
    expectSafe(file instanceof Blob && (await isBytes(file)), 'Phải trả Blob đúng từng byte');
  });

  it.each(['equipment', 'modules', 'contacts'] as const)(
    '14-C4: downloadImportTemplate gửi đúng loại %s',
    async (kind) => {
      const { http, onlyCall } = setupDownload();
      const { signal } = new AbortController();
      const file = await downloadImportTemplate(http, kind, signal).catch(() => null);
      const { url, init } = onlyCall();
      expectSafe(
        init?.method === 'GET' && url.pathname === '/api/v1/equipment/import/template',
        'Phải GET đúng địa chỉ',
      );
      expectSafe(url.search === `?kind=${kind}`, 'Chỉ được gửi đúng loại tệp mẫu');
      expectSafe(init?.signal === signal, 'Phải chuyển đúng signal');
      expectSafe(file instanceof Blob && (await isBytes(file)), 'Phải trả Blob đúng từng byte');
    },
  );
});
