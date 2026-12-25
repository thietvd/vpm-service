import { act, renderHook } from '@testing-library/react';
import type { ContactDto, EquipmentDetailDto, Permission } from '@vpm/shared';
import { describe, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import {
  advanceClock,
  apiError,
  canonicalJson,
  makeContact,
  settle,
  setupCustomerTests,
} from '../../test/helpers/customers';
import { createDeferred } from '../../test/helpers/deferred';
import {
  biosCanary,
  cacheHolds,
  makeEquipmentDetail,
  OS_ITEMS,
} from '../../test/helpers/equipment-form';
import { expectK7Invalidated, expectK7Untouched, seedK7Cache } from '../../test/helpers/k7';
import { createTestQueryClient } from '../../test/helpers/query';
import { waitForSafe } from '../../test/helpers/safe-dom';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import { useReloadAck } from '../pages/customers/useRecordModal';
import {
  buildEquipmentCreate,
  buildEquipmentUpdate,
  draftFromEquipment,
} from '../pages/equipment/equipment-form';
import { useOsCatalog } from '../pages/equipment/useOsCatalog';
import {
  equipmentDetailKeys,
  useEquipmentContactsUpdate,
  useEquipmentCreate,
  useEquipmentUpdate,
  useGetEquipment,
  useGetEquipmentLog,
  useGetEquipmentModules,
  useGetEquipmentTickets,
  useReadBiosPassword,
} from './equipment-detail';
import * as scopedWrites from './scoped-write';

const ME_ID = 5;
const SCOPE = 4;
const PAGE = { page: 2, page_size: 20 };
/** Viết thẳng, không lấy từ `equipmentDetailKeys`. */
const DETAIL_KEY = ['equipment', 'getEquipment', ME_ID, 101];

const DETAIL = makeEquipmentDetail({ version: 3, contacts: [makeContact()] });
const CREATE_INPUT = buildEquipmentCreate(draftFromEquipment(DETAIL, false));
const UPDATE_INPUT = buildEquipmentUpdate(draftFromEquipment(DETAIL, false), DETAIL);
const CONTACTS_INPUT = { contact_ids: [51, 52], base_contact_ids: [51] };
const NEW_CONTACTS: ContactDto[] = [makeContact(), makeContact({ id: 52 })];

const ALL: Permission[] = [
  'equipment.view',
  'equipment.manage',
  'contact.manage',
  'equipment.view_sensitive',
];

const same = (actual: unknown, expected: unknown) =>
  canonicalJson(actual) === canonicalJson(expected);

function useWrites() {
  return {
    create: useEquipmentCreate(),
    update: useEquipmentUpdate(101),
    contacts: useEquipmentContactsUpdate(101),
    bios: useReadBiosPassword(101),
  };
}
type Writes = ReturnType<typeof useWrites>;

interface Command {
  name: string;
  lockId: string;
  permission: Permission;
  method: string;
  path: string;
  run: (handles: Writes, expectedScope?: number) => Promise<{ status: string }>;
}

const CREATE: Command = {
  name: 'tạo máy',
  lockId: 'equipment-create',
  permission: 'equipment.manage',
  method: 'POST',
  path: '/equipment',
  run: ({ create }, expectedScope = SCOPE) => create.create({ input: CREATE_INPUT, expectedScope }),
};
const UPDATE: Command = {
  name: 'sửa máy',
  lockId: 'equipment:101',
  permission: 'equipment.manage',
  method: 'PUT',
  path: '/equipment/101',
  run: ({ update }, expectedScope = SCOPE) => update.update({ input: UPDATE_INPUT, expectedScope }),
};
const CONTACTS: Command = {
  name: 'gắn liên hệ',
  lockId: 'equipment:101',
  permission: 'contact.manage',
  method: 'PUT',
  path: '/equipment/101/contacts',
  run: ({ contacts }, expectedScope = SCOPE) =>
    contacts.update({ base: DETAIL, input: CONTACTS_INPUT, expectedScope }),
};
const BIOS: Pick<Command, 'name' | 'permission' | 'method' | 'path' | 'run'> = {
  name: 'đọc BIOS',
  permission: 'equipment.view_sensitive',
  method: 'GET',
  path: '/equipment/101/bios-password',
  run: ({ bios }, expectedScope = SCOPE) => bios.read({ expectedScope }),
};
const WRITES = [CREATE, UPDATE, CONTACTS];

type Handler = (method: string, path: string) => unknown;

function serve(_method: string, path: string): unknown {
  if (path.endsWith('/contacts')) return NEW_CONTACTS;
  if (path.endsWith('/bios-password')) return { bios_password: null };
  if (path.endsWith('/modules')) return [];
  if (path.endsWith('/tickets') || path.endsWith('/log')) return { items: [], total: 0 };
  return DETAIL;
}

function mockHttp(handler: Handler = serve) {
  const spy = vi.spyOn(http, 'request').mockImplementation((method: string, path: string) =>
    Promise.resolve().then(() => {
      advanceClock();
      return handler(method, path);
    }),
  );
  return {
    all: () => spy.mock.calls.map(([method, path]) => `${method} ${path}`),
    count: (method: string, path: string) =>
      spy.mock.calls.filter((call) => call[0] === method && call[1] === path).length,
  };
}

function setup<T>(useHook: () => T, permissions: Permission[] = ALL) {
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions }),
    scopeGeneration: SCOPE,
  });
  const queryClient = createTestQueryClient();
  const hook = renderHook(useHook, { wrapper: session.createWrapper(queryClient) });
  return { session, queryClient, hook };
}

describe('queries/equipment-detail (EQ-02)', () => {
  setupCustomerTests();

  describe('hook đọc', () => {
    const useReads = () => [
      useGetEquipment(101),
      useGetEquipmentModules(101),
      useGetEquipmentTickets(101, PAGE),
      useGetEquipmentLog(101, PAGE),
    ];

    it('13-W1: bốn khóa đọc theo người và máy, hai danh sách phân trang có thêm truy vấn', () => {
      expectSafe(
        same(
          [
            equipmentDetailKeys.getEquipment(ME_ID, 101),
            equipmentDetailKeys.getEquipmentModules(ME_ID, 101),
            equipmentDetailKeys.getEquipmentTickets(ME_ID, 101, PAGE),
            equipmentDetailKeys.getEquipmentLog(ME_ID, 101, PAGE),
          ],
          [
            ['equipment', 'getEquipment', 5, 101],
            ['equipment', 'getEquipmentModules', 5, 101],
            ['equipment', 'getEquipmentTickets', 5, 101, { page: 2, page_size: 20 }],
            ['equipment', 'getEquipmentLog', 5, 101, { page: 2, page_size: 20 }],
          ],
        ),
        'Khóa đọc phải đúng dạng',
      );
    });

    it('13-W1: mỗi hook gọi đúng địa chỉ và cất vào đúng khóa', async () => {
      const calls = mockHttp();
      const { hook, queryClient } = setup(useReads);
      await waitForSafe(
        () => hook.result.current.every((item) => item.isSuccess),
        'Bốn nguồn phải tải xong',
      );
      expectSafe(
        same(calls.all().sort(), [
          'GET /equipment/101',
          'GET /equipment/101/log',
          'GET /equipment/101/modules',
          'GET /equipment/101/tickets',
        ]),
        'Mỗi nguồn đúng một GET',
      );
      const keys = [
        DETAIL_KEY,
        ['equipment', 'getEquipmentModules', ME_ID, 101],
        ['equipment', 'getEquipmentTickets', ME_ID, 101, PAGE],
        ['equipment', 'getEquipmentLog', ME_ID, 101, PAGE],
      ];
      expectSafe(
        keys.every((key) => queryClient.getQueryData(key) !== undefined),
        'Dữ liệu phải nằm ở khóa của người đang đăng nhập',
      );
    });

    it('13-W2: thiếu equipment.view thì 0 GET, enabled sai cũng 0 GET', async () => {
      const calls = mockHttp();
      setup(
        useReads,
        ALL.filter((item) => item !== 'equipment.view'),
      );
      setup(() => [
        useGetEquipment(101, false),
        useGetEquipmentModules(101, false),
        useGetEquipmentTickets(101, PAGE, false),
        useGetEquipmentLog(101, PAGE, false),
      ]);
      await settle();
      expectSafe(calls.all().length === 0, 'Không được gửi GET nào');
    });
  });

  describe('hook ghi và đọc BIOS', () => {
    it.each([...WRITES, BIOS])(
      '13-W2: có mọi quyền trừ $permission thì $name trả stale, 0 yêu cầu',
      async ({ permission, run }) => {
        const calls = mockHttp();
        const { hook } = setup(
          useWrites,
          ALL.filter((item) => item !== permission),
        );
        const result = await act(() => run(hook.result.current));
        expectSafe(calls.all().length === 0, 'Thiếu quyền thì không được gửi');
        expectSafe(result.status === 'stale', 'Thiếu quyền thì trả stale');
      },
    );

    it.each([...WRITES, BIOS])(
      '13-W2: chỉ cần $permission là $name gửi đúng một yêu cầu',
      async ({ permission, method, path, run }) => {
        const calls = mockHttp();
        const { hook } = setup(useWrites, [permission]);
        const result = await act(() => run(hook.result.current));
        expectSafe(same(calls.all(), [`${method} ${path}`]), 'Phải gửi đúng một yêu cầu');
        expectSafe(result.status === 'succeeded', 'Đủ quyền thì phải thành công');
      },
    );

    it.each(WRITES)(
      '13-W3: $name truyền đúng khóa ghi, khóa hủy và không đọc lại phiên',
      async ({ lockId, run }) => {
        const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
        mockHttp();
        const { hook } = setup(useWrites);
        await act(() => run(hook.result.current));
        expectSafe(coreSpy.mock.calls.length === 1, 'Phải gọi lõi ghi đúng một lần');
        const options = coreSpy.mock.calls[0]![1];
        expectSafe(options.lockId === lockId, 'Phải đúng khóa ghi');
        expectSafe(options.refreshSession === 'never', 'Không được đọc lại phiên');
        expectSafe(same(options.cancelKeys, [['equipment']]), 'Phải đúng khóa hủy');
      },
    );

    it.each([...WRITES, BIOS])(
      '13-W3: $name xong thì làm mới thiết bị, nhật ký và không đụng khách hàng',
      async ({ run }) => {
        mockHttp();
        const { hook, queryClient } = setup(useWrites);
        const [stations, candidates, users, user, teams, equipment, sla, audit] = seedK7Cache(
          queryClient,
          ME_ID,
        );
        const logKey = ['equipment', 'getEquipmentLog', ME_ID, 101, PAGE];
        const customerKey = ['customers', 'getCustomer', ME_ID, 20];
        for (const key of [DETAIL_KEY, logKey, customerKey]) {
          queryClient.setQueryData(key, { seeded: true });
        }
        await act(() => run(hook.result.current));
        expectK7Invalidated(
          queryClient,
          [equipment!, DETAIL_KEY, logKey],
          'Khóa thiết bị phải được làm mới',
        );
        expectK7Invalidated(queryClient, [audit!], 'Khóa nhật ký phải được làm mới');
        expectK7Untouched(
          queryClient,
          [customerKey, stations!, candidates!, users!, user!, teams!, sla!],
          'Khóa không liên quan phải giữ nguyên',
        );
      },
    );

    it('13-W3: gắn liên hệ trả bản gốc kèm liên hệ mới, không tự ghi vào cache', async () => {
      mockHttp();
      const { hook, queryClient } = setup(useWrites);
      const result = await act(() =>
        hook.result.current.contacts.update({
          base: DETAIL,
          input: CONTACTS_INPUT,
          expectedScope: SCOPE,
        }),
      );
      expectSafe(
        result.status === 'succeeded' && same(result.data, { ...DETAIL, contacts: NEW_CONTACTS }),
        'Phải trả bản gốc kèm liên hệ máy chủ vừa trả',
      );
      expectSafe(
        queryClient.getQueryData(DETAIL_KEY) === undefined,
        'Không được ghi kết quả vào cache',
      );
    });

    it('13-W4: vừa lưu máy, chưa đọc lại chi tiết thì ghi liên hệ của máy đó trả busy, máy khác vẫn ghi được', async () => {
      const reread = createDeferred<EquipmentDetailDto>();
      let detailGets = 0;
      const calls = mockHttp((method, path) => {
        if (method === 'GET' && path === '/equipment/101') {
          detailGets += 1;
          return detailGets === 1 ? DETAIL : reread.promise;
        }
        return serve(method, path);
      });
      const { hook } = setup(() => {
        const detail = useGetEquipment(101);
        const update = useEquipmentUpdate(101);
        const contacts = useEquipmentContactsUpdate(101);
        useReloadAck({ queryKey: DETAIL_KEY, query: detail, isDenied: false, write: update });
        return { detail, update, contacts, other: useEquipmentContactsUpdate(102) };
      });
      const attach = (target: 'contacts' | 'other') =>
        act(() =>
          hook.result.current[target].update({
            base: DETAIL,
            input: CONTACTS_INPUT,
            expectedScope: SCOPE,
          }),
        );
      await waitForSafe(() => hook.result.current.detail.isSuccess, 'Chi tiết phải tải xong');
      const saved = await act(() =>
        hook.result.current.update.update({
          input: { ...UPDATE_INPUT, customer_id: 21, branch_id: null },
          expectedScope: SCOPE,
        }),
      );
      expectSafe(saved.status === 'succeeded', 'Lưu máy phải thành công');
      await waitForSafe(() => detailGets === 2, 'Chi tiết phải đang được đọc lại');

      const early = await attach('contacts');
      expectSafe(
        calls.count('PUT', '/equipment/101/contacts') === 0,
        'Chưa đọc lại thì không được gửi',
      );
      expectSafe(early.status === 'busy', 'Chưa đọc lại thì phải trả busy');
      expectSafe(
        (await attach('other')).status === 'succeeded' &&
          calls.count('PUT', '/equipment/102/contacts') === 1,
        'Máy khác không được bị khóa',
      );

      await act(async () => {
        advanceClock();
        reread.resolve({ ...DETAIL, version: 4 });
        await reread.promise;
      });
      await waitForSafe(
        () => hook.result.current.contacts.syncState.phase === 'idle',
        'Đọc lại xong thì khóa phải mở',
      );
      expectSafe(
        (await attach('contacts')).status === 'succeeded' &&
          calls.count('PUT', '/equipment/101/contacts') === 1,
        'Đọc lại xong thì phải ghi được',
      );
    });

    describe('13-W5: lỗi ghi và đọc lại chi tiết', () => {
      const failWith = async (command: Pick<Command, 'method' | 'path' | 'run'>, error: Error) => {
        const calls = mockHttp((method, path) => {
          if (method === command.method && path === command.path) throw error;
          return serve(method, path);
        });
        const { hook } = setup(() => ({ detail: useGetEquipment(101), writes: useWrites() }));
        await waitForSafe(() => hook.result.current.detail.isSuccess, 'Chi tiết phải tải xong');
        const result = await act(() => command.run(hook.result.current.writes));
        await settle();
        expectSafe(
          result.status === 'error' && 'error' in result && result.error === error,
          'Phải trả đúng lỗi của máy chủ',
        );
        return calls.count('GET', '/equipment/101');
      };

      it.each([
        ['sửa máy 403', UPDATE, 403, 'FORBIDDEN'],
        ['sửa máy 404', UPDATE, 404, 'NOT_FOUND'],
        ['sửa máy 422 EQUIPMENT_HAS_CONTACTS', UPDATE, 422, 'EQUIPMENT_HAS_CONTACTS'],
        ['gắn liên hệ 403', CONTACTS, 403, 'FORBIDDEN'],
        ['gắn liên hệ 404', CONTACTS, 404, 'NOT_FOUND'],
        ['đọc BIOS 403', BIOS, 403, 'FORBIDDEN'],
        ['đọc BIOS 404', BIOS, 404, 'NOT_FOUND'],
      ] as const)(
        '13-W5: %s thì chi tiết được đọc lại đúng một lần',
        async (_name, command, status, code) => {
          expectSafe(
            (await failWith(command, apiError(status, code))) === 2,
            'Phải có đúng một GET chi tiết mới',
          );
        },
      );

      it.each([
        ['sửa máy 500', UPDATE, 500, 'INTERNAL_ERROR'],
        ['sửa máy 409 STALE_VERSION', UPDATE, 409, 'STALE_VERSION'],
        ['sửa máy 422 khác', UPDATE, 422, 'SLA_LEVEL_INVALID'],
        ['gắn liên hệ 409 STALE_VERSION', CONTACTS, 409, 'STALE_VERSION'],
        ['gắn liên hệ 422 CONTACT_NOT_OF_CUSTOMER', CONTACTS, 422, 'CONTACT_NOT_OF_CUSTOMER'],
        ['đọc BIOS 500', BIOS, 500, 'INTERNAL_ERROR'],
      ] as const)('13-W5: %s thì hook không tự đọc lại', async (_name, command, status, code) => {
        expectSafe(
          (await failWith(command, apiError(status, code))) === 1,
          'Không được có GET chi tiết mới',
        );
      });
    });

    it('13-W6: đọc BIOS trả nguyên văn, cache không giữ lúc đang đọc và sau khi đọc', async () => {
      const secret = biosCanary();
      const held = createDeferred<{ bios_password: string | null }>();
      mockHttp((method, path) =>
        path.endsWith('/bios-password') ? held.promise : serve(method, path),
      );
      const { hook, queryClient } = setup(() => ({
        detail: useGetEquipment(101),
        bios: useReadBiosPassword(101),
      }));
      await waitForSafe(() => hook.result.current.detail.isSuccess, 'Chi tiết phải tải xong');
      const reading = hook.result.current.bios.read({ expectedScope: SCOPE });
      await settle();
      expectSafe(!cacheHolds(queryClient, secret), 'Đang đọc thì cache không được có mật khẩu');
      const result = await act(() => {
        held.resolve({ bios_password: secret });
        return reading;
      });
      expectSafe(
        result.status === 'succeeded' && result.biosPassword === secret,
        'Phải trả đúng mật khẩu, kể cả khoảng trắng',
      );
      await settle();
      expectSafe(!cacheHolds(queryClient, secret), 'Đọc xong thì cache không được có mật khẩu');
      // Phép tìm phải tìm ra được, nếu không hai khẳng định trên vô nghĩa.
      queryClient.setQueryData(['probe'], { value: secret });
      expectSafe(cacheHolds(queryClient, secret), 'Phép tìm trong cache phải hoạt động');
    });

    it('13-W6: máy chưa đặt BIOS thì trả null', async () => {
      mockHttp();
      const { hook } = setup(() => useReadBiosPassword(101));
      const result = await act(() => hook.result.current.read({ expectedScope: SCOPE }));
      expectSafe(
        result.status === 'succeeded' && result.biosPassword === null,
        'Chưa đặt thì phải trả null',
      );
    });

    /** Bước cuối của lõi ghi, sau lần lõi tự kiểm thế hệ. */
    const changeScopeAtTheEnd = (
      queryClient: ReturnType<typeof createTestQueryClient>,
      session: ReturnType<typeof createFakeSession>,
    ) =>
      vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(() => {
        session.setScopeGeneration(SCOPE + 1);
        return Promise.resolve();
      });

    it('13-W7: đổi thế hệ ở bước cuối của lõi thì đọc BIOS trả stale, không kèm mật khẩu', async () => {
      const secret = biosCanary();
      mockHttp((method, path) =>
        path.endsWith('/bios-password') ? { bios_password: secret } : serve(method, path),
      );
      const { hook, queryClient, session } = setup(() => useReadBiosPassword(101));
      const spy = changeScopeAtTheEnd(queryClient, session);
      const result = await act(() => hook.result.current.read({ expectedScope: SCOPE }));
      expectSafe(spy.mock.calls.length > 0, 'Lõi phải chạy tới bước làm mới');
      expectSafe(result.status === 'stale', 'Khác thế hệ thì phải trả stale');
      expectSafe(!('biosPassword' in result), 'Không được kèm mật khẩu');
    });

    it.each(WRITES)(
      '13-W8: đổi thế hệ ở bước cuối của lõi thì $name trả stale, không kèm dữ liệu',
      async ({ run }) => {
        mockHttp();
        const { hook, queryClient, session } = setup(useWrites);
        const spy = changeScopeAtTheEnd(queryClient, session);
        const result = await act(() => run(hook.result.current));
        expectSafe(spy.mock.calls.length > 0, 'Lõi phải chạy tới bước làm mới');
        expectSafe(result.status === 'stale', 'Khác thế hệ thì phải trả stale');
        expectSafe(!('data' in result), 'Không được kèm dữ liệu');
      },
    );
  });

  describe('useOsCatalog', () => {
    it('lấy cả mã đã ngừng, chưa bật thì 0 GET, bị 403 thì mất dữ liệu cũ', async () => {
      let isDenied = false;
      const spy = vi.spyOn(http, 'request').mockImplementation(() =>
        Promise.resolve().then(() => {
          if (isDenied) throw apiError(403, 'FORBIDDEN');
          return OS_ITEMS;
        }),
      );
      const session = createFakeSession({ me: makeMe({ id: ME_ID }) });
      const queryClient = createTestQueryClient();
      const hook = renderHook(({ enabled }) => useOsCatalog(enabled), {
        initialProps: { enabled: false },
        wrapper: session.createWrapper(queryClient),
      });
      await settle();
      expectSafe(spy.mock.calls.length === 0, 'Chưa bật thì không được đọc');
      hook.rerender({ enabled: true });
      await waitForSafe(() => hook.result.current.isReady, 'Danh mục phải tải xong');
      expectSafe(hook.result.current.data?.length === 3, 'Phải có cả mã đã ngừng');
      const call = spy.mock.calls[0]!;
      expectSafe(
        call[1] === '/catalog/OS' && call[2]?.query?.['include_inactive'] === true,
        'Phải đọc đúng nhóm, kèm mã đã ngừng',
      );
      isDenied = true;
      await act(() => queryClient.invalidateQueries({ queryKey: ['org'] }));
      await waitForSafe(() => hook.result.current.isFailed, 'Bị từ chối thì phải báo lỗi');
      expectSafe(hook.result.current.data === undefined, 'Dữ liệu cũ phải mất');
    });
  });
});
