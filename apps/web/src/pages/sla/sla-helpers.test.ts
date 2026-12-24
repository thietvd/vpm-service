import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { readSettledQuery } from '../../queries/settled-query';
import { readyData } from './sla-helpers';

const KEY = ['sla', 'listCalendars', 5];

/** Kết quả observer ở lần dựng đầu, trước khi đăng ký, trên cache tải xong từ `ageMs` trước. */
function firstRender(ageMs: number) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(KEY, ['bản trong cache'], { updatedAt: Date.now() - ageMs });
  const options = queryClient.defaultQueryOptions({
    queryKey: KEY,
    queryFn: () => ['bản mới'],
    staleTime: 30_000,
  });
  options._optimisticResults = 'optimistic';
  const query = new QueryObserver(queryClient, options).getOptimisticResult(options);
  return { query, settled: readSettledQuery<string[]>(queryClient, KEY) };
}

describe('pages/sla/sla-helpers readyData', () => {
  it('11-16.1a: cache quá hạn còn success/idle mà observer đã báo đang tải thì chưa có bản để dựng nháp', () => {
    const { query, settled } = firstRender(60_000);
    expect(settled).toStrictEqual(['bản trong cache']);
    expect([query.isSuccess, query.isFetching]).toStrictEqual([true, true]);
    expect(readyData(query, settled)).toBeUndefined();
  });

  it('11-16.1a: cache còn hạn, observer không tải lại thì trả đúng bản trong cache', () => {
    const { query, settled } = firstRender(0);
    expect([query.isSuccess, query.isFetching]).toStrictEqual([true, false]);
    expect(readyData(query, settled)).toStrictEqual(['bản trong cache']);
  });

  it('11-16.1a: observer chưa báo thành công hoặc cache chưa ổn định thì không trả bản nào', () => {
    expect(readyData({ isSuccess: false, isFetching: false }, ['bản'])).toBeUndefined();
    expect(readyData({ isSuccess: true, isFetching: false }, undefined)).toBeUndefined();
  });
});
