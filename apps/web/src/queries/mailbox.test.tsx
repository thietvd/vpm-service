import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { createTestQueryClient } from '../../test/helpers/query';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import { dropEmail, mailboxKeys, useEmailHealth, useListEmailMessages } from './mailbox';

describe('dropEmail', () => {
  it('T05-04b: xóa cả chi tiết và thư gốc của đúng một thư, phản hồi muộn không vào lại cache', async () => {
    const queryClient = createTestQueryClient();
    const late = createDeferred<string>();
    queryClient.setQueryData(mailboxKeys.detail(5, 1), 'chi tiết');
    queryClient.setQueryData(mailboxKeys.source(5, 1), 'bản cũ');
    queryClient.setQueryData(mailboxKeys.detail(5, 2), 'thư khác');
    queryClient.setQueryData(mailboxKeys.source(5, 2), 'thư khác');
    // GET không nghe tín hiệu hủy, nên phản hồi vẫn về sau khi đã xóa.
    const fetching = queryClient
      .fetchQuery({ queryKey: mailboxKeys.source(5, 1), queryFn: () => late.promise })
      .catch(() => undefined);

    await dropEmail(queryClient, 5, 1);
    late.resolve('phản hồi muộn');
    await fetching;

    const has = (queryKey: readonly unknown[]) =>
      queryClient.getQueryCache().find({ queryKey }) !== undefined;
    expectSafe(!has(mailboxKeys.detail(5, 1)), 'Chi tiết phải ra khỏi cache');
    expectSafe(!has(mailboxKeys.source(5, 1)), 'Thư gốc phải ra khỏi cache');
    expectSafe(
      has(mailboxKeys.detail(5, 2)) && has(mailboxKeys.source(5, 2)),
      'Thư khác phải còn nguyên',
    );
  });
});

describe('useEmailHealth', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Chạy hook trong ba phút rồi trả về các yêu cầu đã gửi và các khóa trong cache. */
  async function runForThreeMinutes(useQueryUnderTest: () => unknown) {
    const request = vi.spyOn(http, 'request').mockResolvedValue({ total: 0, items: [] });
    const queryClient = createTestQueryClient();
    const session = createFakeSession({
      me: makeMe({ id: 5, permissions: ['email.handle', 'email_template.manage'] }),
    });
    renderHook(useQueryUnderTest, { wrapper: session.createWrapper(queryClient) });
    await act(() => vi.advanceTimersByTimeAsync(3 * 60_000));
    return {
      sent: request.mock.calls.map(([method, path]) => `${method} ${path}`),
      keys: queryClient
        .getQueryCache()
        .getAll()
        .map(({ queryKey }) => queryKey),
    };
  }

  it('T08-08: đọc lại mỗi 60 giây, dưới khóa riêng của người dùng', async () => {
    const { sent, keys } = await runForThreeMinutes(() => useEmailHealth());
    expect(sent).toEqual(Array.from({ length: 4 }, () => 'GET /emails/health'));
    expect(keys).toEqual([['mailbox', 'health', 5]]);
  });

  it('[Hồi quy] truy vấn không khai refetchInterval thì chỉ đọc một lần', async () => {
    const { sent } = await runForThreeMinutes(() => useListEmailMessages());
    expect(sent).toEqual(['GET /emails']);
  });
});
