import { onlineManager, useQuery, type QueryClient } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { createTestQueryClient, hookWrapper } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { useLatestRecord } from './useLatestRecord';

interface Row {
  id: number;
  version: number;
}

const KEY = ['roles', 'listRoles', 5];
const OLD: Row[] = [{ id: 7, version: 1 }];
const NEW: Row[] = [
  { id: 6, version: 9 },
  { id: 7, version: 2 },
];

function renderLatest(
  queryClient: QueryClient,
  queryFn: () => Promise<Row[]>,
  options: { enabled?: boolean; staleTime?: number } = {},
) {
  return renderHook(
    () => {
      const query = useQuery<Row[], Error>({ queryKey: KEY, queryFn, ...options });
      return useLatestRecord<Row[], Row>({
        queryKey: KEY,
        query,
        pick: (rows) => rows.find((row) => row.id === 7),
      });
    },
    { wrapper: hookWrapper(queryClient) },
  );
}

/** Cache đã có sẵn bản ghi trước khi GET chạy. */
function seededClient(): QueryClient {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(KEY, OLD);
  return queryClient;
}

describe('useLatestRecord', () => {
  afterEach(() => {
    act(() => onlineManager.setOnline(true));
    vi.restoreAllMocks();
  });

  it('08-R1.1: đang GET thì loading dù cache có bản cũ, GET về thì ready với bản mới', async () => {
    const pending = createDeferred<Row[]>();
    const queryFn = vi.fn(() => pending.promise);
    const { result } = renderLatest(seededClient(), queryFn);
    expect(result.current.status).toBe('loading');
    pending.resolve(NEW);
    await waitForSafe(() => result.current.status === 'ready', 'GET về thì phải ready');
    expectSafe(
      result.current.status === 'ready' && result.current.record.version === 2,
      'Phải trả đúng bản ghi mới theo id',
    );
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('08-R1.2: GET về mà không còn bản ghi thì missing', async () => {
    const queryFn = () => Promise.resolve([{ id: 6, version: 9 }]);
    const { result } = renderLatest(seededClient(), queryFn);
    await waitForSafe(() => result.current.status !== 'loading', 'GET phải xong');
    expect(result.current.status).toBe('missing');
    expectSafe(!('record' in result.current), 'Không còn bản ghi thì không trả record');
  });

  it('08-R1.3: GET lỗi thì failed dù cache còn bản cũ, reload gọi GET đúng một lần rồi ready', async () => {
    let fail = true;
    const queryFn = vi.fn(() => (fail ? Promise.reject(new Error('x')) : Promise.resolve(NEW)));
    const { result } = renderLatest(seededClient(), queryFn);
    await waitForSafe(() => result.current.status !== 'loading', 'GET phải xong');
    expect(result.current.status).toBe('failed');
    expect(queryFn).toHaveBeenCalledTimes(1);
    fail = false;
    act(() => result.current.reload());
    await waitForSafe(() => result.current.status === 'ready', 'Tải lại xong phải ready');
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it('08-R1.4: mất mạng thì failed, có mạng lại thì tự chạy tiếp rồi ready', async () => {
    act(() => onlineManager.setOnline(false));
    const queryFn = vi.fn(() => Promise.resolve(NEW));
    const { result } = renderLatest(seededClient(), queryFn);
    expect(result.current.status).toBe('failed');
    expect(queryFn).toHaveBeenCalledTimes(0);
    act(() => onlineManager.setOnline(true));
    await waitForSafe(() => result.current.status === 'ready', 'Có mạng lại thì phải ready');
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('08-R1.5: GET bị hủy sau khi đã đánh dấu cũ thì failed, không trả bản cũ', async () => {
    const queryClient = seededClient();
    const queryFn = vi.fn(() => new Promise<Row[]>(() => {}));
    const { result } = renderLatest(queryClient, queryFn, { staleTime: Infinity });
    expect(result.current.status).toBe('ready');
    act(() => void queryClient.invalidateQueries({ queryKey: KEY, exact: true }));
    expect(result.current.status).toBe('loading');
    await act(() => queryClient.cancelQueries({ queryKey: KEY, exact: true }));
    expectSafe(
      queryClient.getQueryState(KEY)?.fetchStatus === 'idle' &&
        queryClient.getQueryData(KEY) !== undefined,
      'Cảnh dựng: truy vấn đã dừng, cache còn bản cũ',
    );
    await waitForSafe(() => result.current.status !== 'loading', 'Hủy xong phải hết loading');
    expect(result.current.status).toBe('failed');
  });

  it('08-R1.6: truy vấn bị tắt thì failed, reload không gọi GET', async () => {
    const queryFn = vi.fn(() => Promise.resolve(NEW));
    const { result } = renderLatest(seededClient(), queryFn, { enabled: false });
    expect(result.current.status).toBe('failed');
    await act(async () => {
      result.current.reload();
      await Promise.resolve();
    });
    expect(queryFn).toHaveBeenCalledTimes(0);
  });
});
