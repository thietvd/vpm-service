import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import {
  LOGIN_FAILURE_STEP_MS,
  withUniformFailure,
} from '../../src/modules/m1-platform/core/login-timing.js';

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('Task 11A: withUniformFailure timing math (T11-02)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('exports default step constant of 500 ms', () => {
    expect(LOGIN_FAILURE_STEP_MS).toBe(500);
  });

  it('T11-02: failure at elapsed = 0 awaits full 500 ms before rejecting', async () => {
    let clock = 1000;
    const sleeps: number[] = [];
    const gate = createDeferred<void>();
    const sleep = vi.fn(async (ms: number) => {
      sleeps.push(ms);
      await gate.promise;
      clock += ms;
    });

    const boom = new Error('fail-at-0');
    let settled = false;
    const pending = withUniformFailure(() => Promise.reject(boom), {
      stepMs: 500,
      now: () => clock,
      sleep,
    }).then(
      () => {
        settled = true;
        return null;
      },
      (err: unknown) => {
        settled = true;
        return err;
      },
    );

    await flushMicrotasks();
    expect(sleeps).toEqual([500]);
    expect(settled).toBe(false);

    gate.resolve();
    expect(await pending).toBe(boom);
    expect(settled).toBe(true);
    expect(clock - 1000).toBe(500);
  });

  it('T11-02: failure at elapsed = 500 ms finishes at 500 ms without extra sleep', async () => {
    let clock = 2000;
    const sleep = vi.fn((ms: number) => {
      clock += ms;
      return Promise.resolve();
    });

    const boom = new Error('fail-at-500');
    await expect(
      withUniformFailure(
        () => {
          clock += 500;
          return Promise.reject(boom);
        },
        { stepMs: 500, now: () => clock, sleep },
      ),
    ).rejects.toBe(boom);

    expect(sleep).not.toHaveBeenCalled();
    expect(clock - 2000).toBe(500);
  });

  it('T11-02: failure at elapsed = 510 ms awaits 490 ms and rejects at 1000 ms', async () => {
    let clock = 3000;
    const sleeps: number[] = [];
    const gate = createDeferred<void>();
    const sleep = vi.fn(async (ms: number) => {
      sleeps.push(ms);
      await gate.promise;
      clock += ms;
    });

    const boom = new Error('fail-at-510');
    let settled = false;
    const pending = withUniformFailure(
      () => {
        clock += 510;
        return Promise.reject(boom);
      },
      { stepMs: 500, now: () => clock, sleep },
    ).then(
      () => {
        settled = true;
        return null;
      },
      (err: unknown) => {
        settled = true;
        return err;
      },
    );

    await flushMicrotasks();
    expect(sleeps).toEqual([490]);
    expect(settled).toBe(false);

    gate.resolve();
    expect(await pending).toBe(boom);
    expect(settled).toBe(true);
    expect(clock - 3000).toBe(1000);
  });

  it('T11-02: failure at elapsed = 34.8 ms waits until 466 ms (still pending at 465 ms) with exact setTimeout call [466]', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

    let clock = 100;
    let settled = false;
    const boom = new Error('fail-at-34.8');
    const pending = withUniformFailure(
      () => {
        clock += 34.8;
        return Promise.reject(boom);
      },
      { now: () => clock },
    );

    const caught = pending.then(
      () => {
        settled = true;
        return null;
      },
      (err: unknown) => {
        settled = true;
        return err;
      },
    );

    await vi.advanceTimersByTimeAsync(465);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(await caught).toBe(boom);

    const delays = setTimeoutSpy.mock.calls.map((call) => call[1]);
    expect(delays).toEqual([466]);
  });

  it('T11-02: successful attempt returns immediately without calling sleep', async () => {
    let clock = 5000;
    const sleep = vi.fn((ms: number) => {
      clock += ms;
      return Promise.resolve();
    });

    const result = await withUniformFailure(
      () => {
        clock += 37;
        return Promise.resolve({ ok: true });
      },
      { stepMs: 500, now: () => clock, sleep },
    );

    expect(result).toEqual({ ok: true });
    expect(sleep).not.toHaveBeenCalled();
    expect(clock - 5000).toBe(37);
  });
});
