export const LOGIN_FAILURE_STEP_MS = 500;

export interface LoginTiming {
  stepMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  txTimeoutMs?: number;
}

export const LOGIN_TIMING = Symbol('LOGIN_TIMING');

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.ceil(ms));
  });
}

/** Chạy `attempt`. Hỏng thì chỉ ném lỗi khi thời gian từ lúc bắt đầu là bội số của `stepMs`. */
export async function withUniformFailure<T>(
  attempt: () => Promise<T>,
  opts?: { stepMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> },
): Promise<T> {
  const stepMs = opts?.stepMs ?? LOGIN_FAILURE_STEP_MS;
  const now = opts?.now ?? (() => performance.now());
  const sleep = opts?.sleep ?? defaultSleep;
  const start = now();
  try {
    return await attempt();
  } catch (err) {
    const elapsed = Math.max(0, now() - start);
    const waitMs = elapsed === 0 ? stepMs : Math.ceil(elapsed / stepMs) * stepMs - elapsed;
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    throw err;
  }
}
