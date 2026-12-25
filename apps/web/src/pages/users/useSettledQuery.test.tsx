import { useQuery } from '@tanstack/react-query';
import { act, render, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { createTestQueryClient, hookWrapper } from '../../../test/helpers/query';
import { useSettledQuery } from './useSettledQuery';

const KEY = ['r08', 'main'];
const OTHER_KEY = ['r08', 'other'];

/** Dựng hook với dữ liệu 'cũ' đã tải xong của KEY. */
function renderSettled() {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(KEY, 'cũ');
  const view = renderHook(({ queryKey }) => useSettledQuery<string>(queryKey), {
    wrapper: hookWrapper(queryClient),
    initialProps: { queryKey: KEY },
  });
  expect(view.result.current).toBe('cũ');
  return { ...view, queryClient };
}

describe('useSettledQuery (R-08)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('truy vấn khóa khác được tạo lúc dựng thành phần con: không cảnh báo, không dựng lại thừa', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const queryClient = createTestQueryClient();
    const count = { renders: 0 };
    function Child() {
      useQuery({ queryKey: OTHER_KEY, queryFn: () => 'khác', enabled: false });
      return null;
    }
    function Parent() {
      count.renders += 1;
      return useSettledQuery<string>(KEY) === undefined ? null : <Child />;
    }
    render(<Parent />, { wrapper: hookWrapper(queryClient) });
    expect(count.renders).toBe(1);
    act(() => {
      queryClient.setQueryData(KEY, 'mới');
    });
    expectSafe(
      queryClient.getQueryCache().find({ queryKey: OTHER_KEY }) !== undefined,
      'Thành phần con phải tạo truy vấn khóa khác',
    );
    expectSafe(consoleError.mock.calls.length === 0, 'React không được cảnh báo khi dựng');
    expect(count.renders).toBe(2);
  });

  it('khóa của chính thành phần bị xóa rồi được useQuery tạo lại lúc dựng: không cảnh báo', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(KEY, 'cũ');
    const { result } = renderHook(
      () => {
        useQuery({ queryKey: KEY, queryFn: () => 'mới', enabled: false });
        return useSettledQuery<string>(KEY);
      },
      { wrapper: hookWrapper(queryClient) },
    );
    expect(result.current).toBe('cũ');
    act(() => queryClient.removeQueries({ queryKey: KEY }));
    expectSafe(
      queryClient.getQueryCache().find({ queryKey: KEY }) !== undefined,
      'useQuery phải tạo lại truy vấn cùng khóa',
    );
    expectSafe(consoleError.mock.calls.length === 0, 'React không được cảnh báo khi dựng');
    expect(result.current).toBeUndefined();
    act(() => {
      queryClient.setQueryData(KEY, 'mới');
    });
    expect(result.current).toBe('mới');
  });

  it('truy vấn được tạo sẵn dữ liệu (chỉ có sự kiện tạo) thì hook có bản đó', () => {
    const { result, queryClient } = renderSettled();
    act(() => queryClient.removeQueries({ queryKey: KEY }));
    act(() => {
      queryClient.getQueryCache().build(queryClient, { queryKey: KEY, initialData: 'mới' });
    });
    expect(result.current).toBe('mới');
  });

  it('đánh dấu cũ thì hết bản dùng được, tải lại xong thì có bản mới', async () => {
    const { result, queryClient } = renderSettled();
    await act(() => queryClient.invalidateQueries({ queryKey: KEY, refetchType: 'none' }));
    expect(result.current).toBeUndefined();
    await act(() => queryClient.prefetchQuery({ queryKey: KEY, queryFn: () => 'mới' }));
    expect(result.current).toBe('mới');
  });

  it.each([
    { name: 'xong', settled: 'mới' },
    { name: 'lỗi', settled: undefined },
  ])('bắt đầu tải thì hết bản dùng được, tải $name thì trả đúng', async ({ settled }) => {
    const { result, queryClient } = renderSettled();
    const get = createDeferred<string>();
    await act(async () => {
      void queryClient.prefetchQuery({ queryKey: KEY, queryFn: () => get.promise });
      await Promise.resolve();
    });
    expect(result.current).toBeUndefined();
    await act(async () => {
      if (settled === undefined) {
        get.reject(new Error('GET lỗi'));
      } else {
        get.resolve(settled);
      }
      await get.promise.catch(() => undefined);
    });
    expect(queryClient.getQueryState(KEY)?.fetchStatus).toBe('idle');
    expect(result.current).toBe(settled);
  });

  it('bị xóa khỏi cache thì hết bản dùng được, tạo lại cùng khóa thì có bản mới', () => {
    const { result, queryClient } = renderSettled();
    act(() => queryClient.removeQueries({ queryKey: KEY }));
    expect(result.current).toBeUndefined();
    act(() => {
      queryClient.setQueryData(KEY, 'mới');
    });
    expect(result.current).toBe('mới');
  });

  it('đổi khóa thì đọc khóa mới và theo cập nhật của khóa mới', () => {
    const { result, rerender, queryClient } = renderSettled();
    rerender({ queryKey: OTHER_KEY });
    expect(result.current).toBeUndefined();
    act(() => {
      queryClient.setQueryData(OTHER_KEY, 'khác');
    });
    expect(result.current).toBe('khác');
    act(() => {
      queryClient.setQueryData(KEY, 'mới');
    });
    expect(result.current).toBe('khác');
    rerender({ queryKey: KEY });
    expect(result.current).toBe('mới');
  });
});
