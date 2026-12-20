import { describe, expect, it } from 'vitest';
import { createTestQueryClient } from '../../test/helpers/query';
import { readSettledQuery } from './settled-query';

describe('readSettledQuery (KC-15)', () => {
  it('KC-15: returns data only for settled success+idle+non-invalidated queries and undefined for all other states', () => {
    const queryClient = createTestQueryClient();
    const payload = { id: 1, members: [10, 20] };

    // 1. success + idle + not invalidated + defined data -> returns data
    const settledKey = ['teams', 'settled'] as const;
    queryClient.setQueryData(settledKey, payload);
    expect(readSettledQuery<typeof payload>(queryClient, settledKey)).toEqual(payload);

    // 2. success + fetching (background refetch) + not invalidated -> undefined
    const fetchingKey = ['teams', 'fetching'] as const;
    queryClient.setQueryData(fetchingKey, payload);
    queryClient.getQueryCache().find({ queryKey: fetchingKey, exact: true })?.setState({
      status: 'success',
      fetchStatus: 'fetching',
      isInvalidated: false,
      data: payload,
    });
    expect(readSettledQuery<typeof payload>(queryClient, fetchingKey)).toBeUndefined();

    // 3. success + idle + invalidated -> undefined
    const invalidatedKey = ['teams', 'invalidated'] as const;
    queryClient.setQueryData(invalidatedKey, payload);
    queryClient.getQueryCache().find({ queryKey: invalidatedKey, exact: true })?.setState({
      status: 'success',
      fetchStatus: 'idle',
      isInvalidated: true,
      data: payload,
    });
    expect(readSettledQuery<typeof payload>(queryClient, invalidatedKey)).toBeUndefined();

    // 4. success + paused + not invalidated -> undefined
    const pausedKey = ['teams', 'paused'] as const;
    queryClient.setQueryData(pausedKey, payload);
    queryClient.getQueryCache().find({ queryKey: pausedKey, exact: true })?.setState({
      status: 'success',
      fetchStatus: 'paused',
      isInvalidated: false,
      data: payload,
    });
    expect(readSettledQuery<typeof payload>(queryClient, pausedKey)).toBeUndefined();

    // 5. error + idle + not invalidated + stale data still present -> undefined (tests status guard alone)
    const errorWithDataKey = ['teams', 'error-with-data'] as const;
    queryClient.setQueryData(errorWithDataKey, payload);
    queryClient
      .getQueryCache()
      .find({ queryKey: errorWithDataKey, exact: true })
      ?.setState({
        status: 'error',
        fetchStatus: 'idle',
        isInvalidated: false,
        data: payload,
        error: new Error('refetch failed'),
      });
    expect(readSettledQuery<typeof payload>(queryClient, errorWithDataKey)).toBeUndefined();

    // 6. success + idle + not invalidated + data=undefined -> undefined (tests data !== undefined guard alone)
    const undefinedDataKey = ['teams', 'undefined-data'] as const;
    queryClient.setQueryData(undefinedDataKey, payload);
    queryClient.getQueryCache().find({ queryKey: undefinedDataKey, exact: true })?.setState({
      status: 'success',
      fetchStatus: 'idle',
      isInvalidated: false,
      data: undefined,
    });
    expect(readSettledQuery<typeof payload>(queryClient, undefinedDataKey)).toBeUndefined();

    // 7. missing key -> undefined
    expect(readSettledQuery<typeof payload>(queryClient, ['teams', 'missing'])).toBeUndefined();
  });
});
