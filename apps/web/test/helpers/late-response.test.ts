import { createHttp } from '@vpm/api-client';
import { describe, expect, it, vi } from 'vitest';
import { createDeferred } from './deferred';
import { lateCall, settleLate } from './late-response';

/**
 * Cho mọi việc đang chờ chạy hết qua nhiều vòng của vòng lặp sự kiện, không theo đồng hồ.
 * `act` tự chèn vài vòng trước khi xong, nên chờ vài vi tác vụ thì chưa thấy được hàm đã xong sớm.
 */
async function drainTasks(): Promise<void> {
  for (let round = 0; round < 20; round += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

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

  it('settleLate waits for late, then sentinel, before resolving', async () => {
    const late = createDeferred<void>();
    const sentinel = createDeferred<void>();
    let released = false;
    let sentinelCalled = false;
    let settled = false;

    const pending = settleLate(
      () => {
        released = true;
      },
      late.promise,
      () => {
        sentinelCalled = true;
        return sentinel.promise;
      },
    ).then(() => {
      settled = true;
    });

    await drainTasks();
    expect(released).toBe(true);
    expect(sentinelCalled).toBe(false);
    expect(settled).toBe(false);

    late.resolve();
    await drainTasks();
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

    await drainTasks();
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
