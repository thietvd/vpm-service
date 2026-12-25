import { act, renderHook } from '@testing-library/react';
import { IMPORT_KINDS } from '@vpm/api-client';
import type { ImportResult, Permission } from '@vpm/shared';
import { describe, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { apiError, settle, setupCustomerTests } from '../../test/helpers/customers';
import { createDeferred } from '../../test/helpers/deferred';
import { expectK7Invalidated, expectK7Untouched } from '../../test/helpers/k7';
import { createTestQueryClient } from '../../test/helpers/query';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import { isUnknownImportOutcome, useEquipmentImport, type ImportRequest } from './excel';

const ME_ID = 5;
const SCOPE = 4;

/** Viết thẳng, không lấy từ các hàm khóa. */
const AFFECTED_KEYS = [
  ['equipment', 'listEquipment', ME_ID, { page: 1 }],
  ['equipment', 'getEquipment', ME_ID, 101],
  ['equipment', 'getEquipmentModules', ME_ID, 101],
  ['customers', 'listBranches', ME_ID, 7],
  ['customers', 'listContacts', ME_ID, 7, null],
  ['audit', 'listAudit', ME_ID, { page: 1 }],
];
const OTHER_KEYS = [['org', 'listStations', ME_ID]];

const RESULT: ImportResult = {
  total_rows: 3,
  valid_rows: 3,
  imported_rows: 3,
  created: 2,
  updated: 1,
  branches_created: [],
  errors: [],
  warnings: [],
};

const makeRequest = (overrides: Partial<ImportRequest> = {}): ImportRequest => ({
  kind: 'equipment',
  file: new Blob(['noi-dung-tu-dung']),
  fileName: 'tep-mau.xlsx',
  mode: 'VALID_ONLY',
  createMissingBranches: true,
  ...overrides,
});

const NETWORK_ERROR = new TypeError('x');
const BROKEN_BODY = new SyntaxError('x');

interface Sent {
  target: string;
  form: FormData;
  signal: AbortSignal | undefined;
}

function mockHttp(reply: () => unknown = () => RESULT) {
  const sent: Sent[] = [];
  vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
    sent.push({
      target: `${method} ${path}`,
      form: opts?.body instanceof FormData ? opts.body : new FormData(),
      signal: opts?.signal,
    });
    return Promise.resolve().then(reply);
  });
  return sent;
}

function setup(permissions: Permission[] = ['equipment.manage']) {
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions }),
    scopeGeneration: SCOPE,
  });
  const queryClient = createTestQueryClient();
  for (const key of [...AFFECTED_KEYS, ...OTHER_KEYS]) queryClient.setQueryData(key, { cu: true });
  const cancel = vi.spyOn(queryClient, 'cancelQueries');
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  /** Trạng thái khóa ở mọi lần dựng, để bắt cả pha chỉ thoáng qua. */
  const phases: string[] = [];
  const hook = renderHook(
    () => {
      const handle = useEquipmentImport();
      phases.push(handle.syncState.phase);
      return handle;
    },
    { wrapper: session.createWrapper(queryClient) },
  );
  const phase = () => hook.result.current.syncState.phase;
  const dryRun = (request = makeRequest(), signal = new AbortController().signal) =>
    hook.result.current.dryRun({ request, expectedScope: SCOPE, signal });
  const commit = (request = makeRequest()) =>
    hook.result.current.commit({ request, expectedScope: SCOPE });
  const acknowledge = () => act(() => hook.result.current.acknowledge(SCOPE));
  return { session, queryClient, cancel, invalidate, phases, phase, dryRun, commit, acknowledge };
}

describe('queries/excel (EQ-03)', () => {
  setupCustomerTests();

  describe('chạy thử', () => {
    it('14-W1: chạy thử thành công thì không hủy, không làm mới khóa, khóa ghi luôn rảnh', async () => {
      const held = createDeferred<ImportResult>();
      const sent = mockHttp(() => held.promise);
      const { dryRun, cancel, invalidate, phases, queryClient } = setup();
      let pending!: ReturnType<typeof dryRun>;
      act(() => {
        pending = dryRun();
      });
      await settle();
      expectSafe(sent.length === 1, 'Phải gửi đúng một POST');
      held.resolve(RESULT);
      const result = await act(() => pending);
      expectSafe(
        result.status === 'succeeded' && result.data === RESULT,
        'Phải trả đúng kết quả của máy chủ',
      );
      expectSafe(cancel.mock.calls.length === 0, 'Không được hủy truy vấn nào');
      expectSafe(invalidate.mock.calls.length === 0, 'Không được làm mới khóa nào');
      expectK7Untouched(queryClient, AFFECTED_KEYS, 'Cache phải giữ nguyên');
      expectSafe(
        phases.every((item) => item === 'idle'),
        'Khóa ghi phải luôn rảnh',
      );
    });

    it.each([
      ['403', apiError(403, 'FORBIDDEN')],
      ['mất mạng', NETWORK_ERROR],
    ])('14-W1: [Ca thêm] chạy thử lỗi %s thì trả lỗi gốc, 0 lần làm mới', async (_name, error) => {
      mockHttp(() => Promise.reject(error));
      const { dryRun, invalidate, phase } = setup();
      const result = await act(() => dryRun());
      expectSafe(result.status === 'error' && result.error === error, 'Phải trả đúng lỗi gốc');
      expectSafe(invalidate.mock.calls.length === 0, 'Không được làm mới khóa nào');
      expectSafe(phase() === 'idle', 'Khóa ghi phải rảnh');
    });

    it('14-W1: [Ca thêm] chuyển signal của lượt tới lớp HTTP', async () => {
      const sent = mockHttp();
      const { dryRun } = setup();
      const controller = new AbortController();
      await act(() => dryRun(makeRequest(), controller.signal));
      expectSafe(sent[0]?.signal === controller.signal, 'Phải dùng đúng signal của lượt');
    });

    it('14-W1: [Ca thêm] thiếu quyền thì bỏ, 0 POST', async () => {
      const sent = mockHttp();
      const { dryRun } = setup(['equipment.view']);
      expectSafe((await act(() => dryRun())).status === 'stale', 'Kết quả phải bị bỏ');
      expectSafe(sent.length === 0, 'Không được gửi POST');
    });

    it('14-W1: [Ca thêm] signal đã hủy trước khi gửi thì bỏ, 0 POST', async () => {
      const sent = mockHttp();
      const { dryRun } = setup();
      const result = await act(() => dryRun(makeRequest(), AbortSignal.abort()));
      expectSafe(result.status === 'stale', 'Kết quả phải bị bỏ');
      expectSafe(sent.length === 0, 'Không được gửi POST');
    });

    it('14-W1: [Ca thêm] khác thế hệ trước khi gửi thì bỏ, 0 POST', async () => {
      const sent = mockHttp();
      const { dryRun, session } = setup();
      session.setScopeGeneration(SCOPE + 1);
      expectSafe((await act(() => dryRun())).status === 'stale', 'Kết quả phải bị bỏ');
      expectSafe(sent.length === 0, 'Không được gửi POST');
    });

    type Setup = ReturnType<typeof setup>;
    const INTERRUPTIONS: [string, (context: Setup, controller: AbortController) => void][] = [
      ['hủy', (_context, controller) => controller.abort()],
      ['đổi thế hệ', ({ session }) => session.setScopeGeneration(SCOPE + 1)],
      ['mất quyền', ({ session }) => session.setLiveState({ me: makeMe({ permissions: [] }) })],
    ];
    it.each(
      INTERRUPTIONS.flatMap(([name, interrupt]) => [
        { name, interrupt, settleWith: 'resolve' as const },
        { name, interrupt, settleWith: 'reject' as const },
      ]),
    )(
      '14-W1: [Ca thêm] $name khi đang chờ rồi mới có phản hồi ($settleWith) thì bỏ',
      async ({ interrupt, settleWith }) => {
        const held = createDeferred<ImportResult>();
        const sent = mockHttp(() => held.promise);
        const context = setup();
        const controller = new AbortController();
        const pending = context.dryRun(makeRequest(), controller.signal);
        expectSafe(sent.length === 1, 'Phải gửi đúng một POST');
        interrupt(context, controller);
        if (settleWith === 'resolve') held.resolve(RESULT);
        else held.reject(new Error('x'));
        const result = await act(() => pending);
        expectSafe(result.status === 'stale', 'Kết quả phải bị bỏ');
        expectSafe(!('data' in result) && !('error' in result), 'Không được kèm dữ liệu hay lỗi');
      },
    );
  });

  describe('nhập thật', () => {
    it.each([
      ['ghi đủ', RESULT],
      ['ghi một phần', { ...RESULT, imported_rows: 1 }],
      ['ghi 0 dòng', { ...RESULT, imported_rows: 0 }],
    ])('14-W2: nhập thật %s thì ba nhóm khóa bị đánh dấu cũ', async (_name, data) => {
      mockHttp(() => data);
      const { commit, phase, queryClient } = setup();
      const result = await act(() => commit());
      expectSafe(
        result.status === 'succeeded' && result.data === data,
        'Phải trả đúng kết quả của máy chủ',
      );
      expectK7Invalidated(queryClient, AFFECTED_KEYS, 'Ba nhóm khóa phải bị đánh dấu cũ');
      expectK7Untouched(queryClient, OTHER_KEYS, 'Nhóm khác không được đổi');
      expectSafe(phase() === 'awaiting_reload', 'Khóa ghi phải chờ xác nhận');
    });

    it.each([
      ['500', apiError(500, 'INTERNAL_ERROR')],
      ['mất mạng', NETWORK_ERROR],
      ['thân 200 đọc không được', BROKEN_BODY],
    ])(
      '14-W3: lỗi %s là chưa rõ kết quả: trả lỗi gốc, làm mới ba nhóm khóa, khóa ghi chờ xác nhận',
      async (_name, error) => {
        mockHttp(() => Promise.reject(error));
        const { commit, phase, queryClient } = setup();
        const result = await act(() => commit());
        expectSafe(result.status === 'error' && result.error === error, 'Phải trả đúng lỗi gốc');
        expectK7Invalidated(queryClient, AFFECTED_KEYS, 'Ba nhóm khóa phải bị đánh dấu cũ');
        expectSafe(phase() === 'awaiting_reload', 'Khóa ghi phải chờ xác nhận');
      },
    );

    it.each([
      ['403', apiError(403, 'FORBIDDEN')],
      ['429', apiError(429, 'RATE_LIMITED')],
    ])(
      '14-W3: lỗi %s chắc chắn chưa ghi: không làm mới, khóa ghi về rảnh',
      async (_name, error) => {
        mockHttp(() => Promise.reject(error));
        const { commit, phase, queryClient } = setup();
        const result = await act(() => commit());
        expectSafe(result.status === 'error' && result.error === error, 'Phải trả đúng lỗi gốc');
        expectK7Untouched(queryClient, AFFECTED_KEYS, 'Cache phải giữ nguyên');
        expectSafe(phase() === 'idle', 'Khóa ghi phải rảnh');
      },
    );

    it.each([
      ['400', apiError(400, 'VALIDATION_FAILED'), false],
      ['499', apiError(499, 'INTERNAL_ERROR'), false],
      ['500', apiError(500, 'INTERNAL_ERROR'), true],
      ['502', apiError(502, 'INTERNAL_ERROR'), true],
      ['399', apiError(399, 'INTERNAL_ERROR'), true],
      ['mất mạng', NETWORK_ERROR, true],
      ['thân hỏng', BROKEN_BODY, true],
      ['giá trị lạ', undefined, true],
    ])('14-W3: isUnknownImportOutcome với %s', (_name, error, expected) => {
      expectSafe(isUnknownImportOutcome(error) === expected, 'Phân loại lỗi phải đúng');
    });

    it('14-W4: hai lần liền chỉ 1 POST, trước khi xác nhận vẫn bận, xác nhận xong thì gửi được', async () => {
      const held = createDeferred<ImportResult>();
      const sent = mockHttp(() => held.promise);
      const { commit, acknowledge, phase } = setup();
      let first!: ReturnType<typeof commit>;
      let second!: ReturnType<typeof commit>;
      act(() => {
        first = commit();
        second = commit();
      });
      expectSafe(sent.length === 1, 'Hai lần liền chỉ được gửi một POST');
      expectSafe((await act(() => second)).status === 'busy', 'Lần hai phải báo bận');
      expectSafe(phase() === 'writing', 'Lượt đầu vẫn đang ghi');
      held.resolve(RESULT);
      expectSafe((await act(() => first)).status === 'succeeded', 'Lượt đầu phải xong');

      expectSafe((await act(() => commit())).status === 'busy', 'Chưa xác nhận thì vẫn bận');
      expectSafe(sent.length === 1, 'Chưa xác nhận thì không được gửi');

      acknowledge();
      expectSafe(phase() === 'idle', 'Xác nhận xong khóa ghi phải rảnh');
      expectSafe((await act(() => commit())).status === 'succeeded', 'Phải gửi lại được');
      expectSafe(sent.length === 2, 'Lượt sau phải có đúng một POST mới');
    });

    const readForm = (form: FormData | undefined) =>
      [...(form ?? new FormData()).entries()]
        .filter(([key]) => key !== 'file' && key !== 'dry_run')
        .map(([key, value]) => `${key}=${typeof value === 'string' ? value : '(tệp)'}`)
        .sort()
        .join('&');
    const readFile = async (form: FormData | undefined) => {
      const file = form?.get('file');
      return file instanceof File ? `${file.name}:${await file.text()}` : null;
    };
    const TARGETS = {
      equipment: 'POST /equipment/import',
      modules: 'POST /equipment/import-modules',
      contacts: 'POST /equipment/import-contacts',
    };
    const FORMS = {
      equipment: (create: boolean) => `create_missing_branches=${create}&mode=VALID_ONLY`,
      modules: () => 'mode=VALID_ONLY',
      contacts: () => 'mode=VALID_ONLY',
    };

    it.each(
      IMPORT_KINDS.flatMap((kind) => [
        { kind, createMissingBranches: true },
        { kind, createMissingBranches: false },
      ]),
    )(
      '14-W5: $kind, tạo chi nhánh $createMissingBranches: nhập thật gửi như chạy thử, chỉ khác dry_run',
      async ({ kind, createMissingBranches }) => {
        const sent = mockHttp();
        const { dryRun, commit } = setup();
        const request = makeRequest({ kind, createMissingBranches });
        await act(() => dryRun(request));
        await act(() => commit(request));
        const [check, real] = sent;
        expectSafe(sent.length === 2, 'Phải có đúng hai POST');
        expectSafe(
          sent.every((item) => item.target === TARGETS[kind]),
          'Cả hai lượt phải tới đúng địa chỉ của loại',
        );
        expectSafe(
          check?.form.get('dry_run') === 'true' && real?.form.get('dry_run') === 'false',
          'Chỉ chạy thử mới có dry_run là true',
        );
        const expected = FORMS[kind](createMissingBranches);
        expectSafe(readForm(check?.form) === expected, 'Chạy thử phải gửi đúng tùy chọn');
        expectSafe(readForm(real?.form) === expected, 'Nhập thật phải gửi đúng tùy chọn');
        const file = 'tep-mau.xlsx:noi-dung-tu-dung';
        expectSafe((await readFile(check?.form)) === file, 'Chạy thử phải gửi đúng tệp');
        expectSafe((await readFile(real?.form)) === file, 'Nhập thật phải gửi đúng tệp');
        expectSafe(real?.signal === undefined, 'Nhập thật không được kèm signal');
      },
    );

    it('14-W4: [Ca thêm] thiếu quyền thì bỏ, 0 POST', async () => {
      const sent = mockHttp();
      const { commit } = setup(['equipment.view']);
      expectSafe((await act(() => commit())).status === 'stale', 'Kết quả phải bị bỏ');
      expectSafe(sent.length === 0, 'Không được gửi POST');
    });

    it.each([
      ['200', () => RESULT],
      ['500', () => Promise.reject(apiError(500, 'INTERNAL_ERROR'))],
    ])(
      '14-W6: đổi thế hệ ở bước cuối của lõi, máy chủ trả %s, thì trả stale, không kèm dữ liệu hay lỗi',
      async (_name, reply) => {
        mockHttp(reply);
        const { commit, invalidate, session } = setup();
        // Bước cuối của lõi ghi, sau lần lõi tự kiểm thế hệ.
        invalidate.mockImplementation(() => {
          session.setScopeGeneration(SCOPE + 1);
          return Promise.resolve();
        });
        const result = await act(() => commit());
        expectSafe(invalidate.mock.calls.length > 0, 'Lõi phải chạy tới bước làm mới');
        expectSafe(result.status === 'stale', 'Khác thế hệ thì phải trả stale');
        expectSafe(!('data' in result) && !('error' in result), 'Không được kèm dữ liệu hay lỗi');
      },
    );

    it('14-W6: [Hồi quy] đổi thế hệ khi đang chờ rồi máy chủ trả 500 thì stale, 0 lần làm mới', async () => {
      const held = createDeferred<ImportResult>();
      const sent = mockHttp(() => held.promise);
      const { commit, invalidate, session } = setup();
      let pending!: ReturnType<typeof commit>;
      act(() => {
        pending = commit();
      });
      expectSafe(sent.length === 1, 'Phải gửi đúng một POST');
      session.setScopeGeneration(SCOPE + 1);
      held.reject(apiError(500, 'INTERNAL_ERROR'));
      expectSafe((await act(() => pending)).status === 'stale', 'Kết quả phải bị bỏ');
      expectSafe(invalidate.mock.calls.length === 0, 'Không được làm mới khóa nào');
    });
  });
});
