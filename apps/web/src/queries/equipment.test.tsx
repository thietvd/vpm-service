import type {
  EquipmentListItemDto,
  EquipmentLookupResponse,
  LookupEquipmentQuery,
  Page,
} from '@vpm/shared';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { equipmentSession, makeLookupItem, queryIs, settle } from '../../test/helpers/equipment';
import { createTestQueryClient } from '../../test/helpers/query';
import { waitForSafe } from '../../test/helpers/safe-dom';
import { http } from '../api/http';
import { useEquipmentLookup, useListEquipment } from './equipment';

const QUERY: LookupEquipmentQuery = { no_type: 1, code: '00123' };
/** Viết thẳng, không dựng bằng `equipmentKeys`. */
const LOOKUP_KEY = ['equipment', 'lookupEquipment', 5, { no_type: 1, code: '00123' }];
const FOUND: EquipmentLookupResponse = { result: 'TIM_THAY', items: [makeLookupItem()] };

function setup<T>(useHook: () => T, session = equipmentSession()) {
  const queryClient = createTestQueryClient();
  const hook = renderHook(useHook, { wrapper: session.createWrapper(queryClient) });
  return { hook, queryClient, session };
}

const mockLookup = () => vi.spyOn(http, 'request').mockResolvedValue(FOUND);

describe('useEquipmentLookup (EQ-01)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('12-W1: chưa có mã cần tra và không truyền enabled thì không gửi, không báo lỗi', async () => {
    const request = mockLookup();
    const { hook } = setup(() => useEquipmentLookup(null));
    await settle();
    expectSafe(request.mock.calls.length === 0, 'Chưa tra thì không được gửi yêu cầu');
    expectSafe(hook.result.current.fetchStatus === 'idle', 'Truy vấn phải đứng yên');
    expectSafe(!hook.result.current.isError, 'Chưa tra thì không được báo lỗi');
  });

  it('12-W1: có mã cần tra thì khóa cache theo người, loại mã và mã', async () => {
    mockLookup();
    const { hook, queryClient } = setup(() => useEquipmentLookup(QUERY));
    await waitForSafe(() => hook.result.current.isSuccess, 'Phải tra xong');
    const keys = queryClient.getQueryCache().getAll();
    expectSafe(
      keys.length === 1 && JSON.stringify(keys[0]!.queryKey) === JSON.stringify(LOOKUP_KEY),
      'Khóa cache phải đúng nguyên dạng',
    );
  });

  it('12-W1: có mã cần tra thì gửi đúng một GET tra mã và trả kết quả', async () => {
    const request = mockLookup();
    const { hook } = setup(() => useEquipmentLookup(QUERY));
    await waitForSafe(() => hook.result.current.isSuccess, 'Phải tra xong');
    expectSafe(request.mock.calls.length === 1, 'Phải gửi đúng một yêu cầu');
    const [method, path, options] = request.mock.calls[0]!;
    expectSafe(method === 'GET' && path === '/equipment/lookup', 'Phải gọi đúng API tra mã');
    expectSafe(
      queryIs(options?.query, { no_type: 1, code: '00123' }),
      'Phải gửi đúng loại mã và mã',
    );
    expectExactIdSet(
      hook.result.current.data?.items.map((item) => item.equipment_id) ?? [],
      [101],
      'Máy trong kết quả',
    );
  });

  it('12-W1: enabled là false thì không gửi dù đã có mã cần tra', async () => {
    const request = mockLookup();
    const { hook } = setup(() => useEquipmentLookup(QUERY, false));
    await settle();
    expectSafe(request.mock.calls.length === 0, 'Bị tắt thì không được gửi yêu cầu');
    expectSafe(hook.result.current.fetchStatus === 'idle', 'Truy vấn phải đứng yên');
  });

  it('12-W2: thiếu equipment.view thì không tự gửi', async () => {
    const request = mockLookup();
    setup(() => useEquipmentLookup(QUERY), equipmentSession(['customer.view', 'sla.manage']));
    await settle();
    expectSafe(request.mock.calls.length === 0, 'Thiếu quyền thì không được gửi yêu cầu');
  });

  it('12-W2: thiếu equipment.view thì gọi refetch cũng không gửi', async () => {
    const request = mockLookup();
    const { hook } = setup(
      () => useEquipmentLookup(QUERY),
      equipmentSession(['customer.view', 'sla.manage']),
    );
    await act(async () => {
      await hook.result.current.refetch();
    });
    await settle();
    expectSafe(request.mock.calls.length === 0, 'Thiếu quyền thì refetch không được gửi');
  });

  it('12-W3: [Hồi quy] đổi thế hệ khi GET đang chờ thì kết quả không vào cache', async () => {
    const held = createDeferred<EquipmentLookupResponse>();
    vi.spyOn(http, 'request').mockReturnValue(held.promise);
    const { hook, queryClient, session } = setup(() => useEquipmentLookup(QUERY));
    await waitForSafe(() => hook.result.current.fetchStatus === 'fetching', 'GET phải đang chờ');
    session.bumpScopeGeneration();
    held.resolve(FOUND);
    await waitForSafe(() => hook.result.current.fetchStatus === 'idle', 'GET cũ phải kết thúc');
    expectSafe(
      hook.result.current.data === undefined && queryClient.getQueryData(LOOKUP_KEY) === undefined,
      'Kết quả của phạm vi trước không được vào cache',
    );
  });
});

describe('useListEquipment (EQ-01)', () => {
  const LIST_KEY = ['equipment', 'listEquipment', 5, { page: 1 }];
  const EMPTY: Page<EquipmentListItemDto> = { items: [], total: 0 };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('147-W2: thiếu equipment.view thì không tự gửi, gọi refetch cũng không gửi', async () => {
    const request = vi.spyOn(http, 'request').mockResolvedValue(EMPTY);
    const { hook } = setup(
      () => useListEquipment({ page: 1 }),
      equipmentSession(['customer.view', 'sla.manage']),
    );
    await settle();
    expectSafe(request.mock.calls.length === 0, 'Thiếu quyền thì không được gửi yêu cầu');
    await act(async () => {
      await hook.result.current.refetch();
    });
    await settle();
    expectSafe(request.mock.calls.length === 0, 'Thiếu quyền thì refetch không được gửi');
  });

  it('147-W3: đổi thế hệ khi GET đang chờ thì kết quả không vào cache', async () => {
    const held = createDeferred<Page<EquipmentListItemDto>>();
    vi.spyOn(http, 'request').mockReturnValue(held.promise);
    const { hook, queryClient, session } = setup(() => useListEquipment({ page: 1 }));
    await waitForSafe(() => hook.result.current.fetchStatus === 'fetching', 'GET phải đang chờ');
    expectSafe(
      queryClient.getQueryCache().find({ queryKey: LIST_KEY, exact: true }) !== undefined,
      'Khóa cache phải đúng nguyên dạng',
    );
    session.bumpScopeGeneration();
    held.resolve(EMPTY);
    await waitForSafe(() => hook.result.current.fetchStatus === 'idle', 'GET cũ phải kết thúc');
    expectSafe(
      hook.result.current.data === undefined && queryClient.getQueryData(LIST_KEY) === undefined,
      'Kết quả của phạm vi trước không được vào cache',
    );
  });
});
