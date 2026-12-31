import { createHttp } from '@vpm/api-client';
import { describe, expect, it, vi } from 'vitest';
import { createDeferred } from './deferred';
import { lateCall, settleLate } from './late-response';

describe('late-response helpers', () => {
  it('lateCall returns the first matching promise and throws when no call matches', () => {
    const http = createHttp({
      baseUrl: 'http://localhost/api/v1',
      fetchImpl: () => Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
    });
    const spy = vi.spyOn(http, 'request');

    expect(() => lateCall(spy, 'GET', '/me')).toThrow(
      'Không tìm thấy lời gọi HTTP khớp phương thức và đường dẫn',
    );

    const first = http.request('GET', '/me');
    const second = http.request('GET', '/me');

    expect(() => lateCall(spy, 'PUT', '/me')).toThrow(
      'Không tìm thấy lời gọi HTTP khớp phương thức và đường dẫn',
    );
    expect(() => lateCall(spy, 'GET', '/other')).toThrow(
      'Không tìm thấy lời gọi HTTP khớp phương thức và đường dẫn',
    );
    expect(lateCall(spy, 'GET', '/me')).toBe(first);
    expect(lateCall(spy, 'GET', '/me')).not.toBe(second);
  });

  it('settleLate does not resolve before sentinel finishes', async () => {
    const late = createDeferred<void>();
    const sentinel = createDeferred<void>();
    let released = false;
    let sentinelCalled = false;
    let settled = false;

    const pending = settleLate(
      () => {
        released = true;
        late.resolve();
      },
      late.promise,
      () => {
        sentinelCalled = true;
        return sentinel.promise;
      },
    ).then(() => {
      settled = true;
    });

    await late.promise;
    await Promise.resolve();
    await Promise.resolve();

    expect(released).toBe(true);
    expect(sentinelCalled).toBe(true);
    expect(settled).toBe(false);

    sentinel.resolve();
    await pending;
    expect(settled).toBe(true);
  });

  it('settleLate finishes cleanly when late rejects and when late is null', async () => {
    const late = createDeferred<void>();
    const sentinel = createDeferred<void>();
    let settled = false;

    const pending = settleLate(
      () => {
        late.reject(new DOMException('Aborted', 'AbortError'));
      },
      late.promise,
      () => sentinel.promise,
    ).then(() => {
      settled = true;
    });

    await late.promise.catch(() => undefined);
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    sentinel.resolve();
    await pending;
    expect(settled).toBe(true);

    let releasedNull = false;
    let sentinelNullCalls = 0;
    await settleLate(
      () => {
        releasedNull = true;
      },
      null,
      () => {
        sentinelNullCalls += 1;
        return Promise.resolve();
      },
    );
    expect(releasedNull).toBe(true);
    expect(sentinelNullCalls).toBe(1);
  });
});
