import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOGIN_FAILURE_STEP_MS,
  withUniformFailure,
} from '../../src/modules/m1-platform/core/login-timing.js';

describe('Task 11A: withUniformFailure timing math (T11-02)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('exports default step constant of 500 ms', () => {
    expect(LOGIN_FAILURE_STEP_MS).toBe(500);
  });

  it('T11-02: failure at elapsed = 0 waits full 500 ms', async () => {
    let clock = 1000;
    const sleeps: number[] = [];
    const sleep = vi.fn((ms: number) => {
      sleeps.push(ms);
      clock += ms;
      return Promise.resolve();
    });

    const boom = new Error('fail-at-0');
    await expect(
      withUniformFailure(() => Promise.reject(boom), { stepMs: 500, now: () => clock, sleep }),
    ).rejects.toBe(boom);

    expect(sleeps).toEqual([500]);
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

  it('T11-02: failure at elapsed = 510 ms rounds up to 1000 ms (sleeps 490 ms)', async () => {
    let clock = 3000;
    const sleeps: number[] = [];
    const sleep = vi.fn((ms: number) => {
      sleeps.push(ms);
      clock += ms;
      return Promise.resolve();
    });

    const boom = new Error('fail-at-510');
    await expect(
      withUniformFailure(
        () => {
          clock += 510;
          return Promise.reject(boom);
        },
        { stepMs: 500, now: () => clock, sleep },
      ),
    ).rejects.toBe(boom);

    expect(sleeps).toEqual([490]);
    expect(clock - 3000).toBe(1000);
  });

  it('T11-02: failure at elapsed = 34.8 ms calls default setTimeout with Math.ceil(465.2) = 466', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

    let clock = 100;
    const boom = new Error('fail-at-34.8');
    const pending = withUniformFailure(
      () => {
        clock += 34.8;
        return Promise.reject(boom);
      },
      { now: () => clock },
    );

    // Attach rejection handler before advancing timers so Vitest does not flag unhandled rejection
    const caught = pending.then(
      () => null,
      (err: unknown) => err,
    );

    await vi.advanceTimersByTimeAsync(466);
    expect(await caught).toBe(boom);

    const delays = setTimeoutSpy.mock.calls.map((call) => call[1]);
    expect(delays).toContain(466);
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
