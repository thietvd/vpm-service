import { describe, it } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { createTestQueryClient } from '../../test/helpers/query';
import { dropEmail, mailboxKeys } from './mailbox';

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
