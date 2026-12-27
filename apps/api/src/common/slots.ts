export interface SlotLimits {
  /** Calls that run at the same time. */
  running: number;
  /** Calls that wait, of all callers together. */
  waiting: number;
  /** Calls of one caller, running and waiting. */
  perKey: number;
  /** The longest wait. */
  waitMs: number;
}

interface WaitingCall {
  /** In the time of `performance.now`. */
  deadline: number;
  start: () => void;
  refuse: () => void;
}

/** The call was refused, or waited too long. Its work never started. */
export class SlotsBusyError extends Error {
  constructor() {
    super('SLOTS_BUSY');
  }
}

/** Runs a few calls at the same time; the others wait in the order they came. */
export class Slots<Key> {
  private free: number;
  private readonly waiting: WaitingCall[] = [];
  private readonly callsByKey = new Map<Key, number>();

  constructor(private readonly limits: SlotLimits) {
    this.free = limits.running;
  }

  /** `key` is the caller. Throws `SlotsBusyError` when there is no place for this call. */
  async run<T>(key: Key, work: () => Promise<T>): Promise<T> {
    const calls = this.callsByKey.get(key) ?? 0;
    if (calls >= this.limits.perKey) {
      throw new SlotsBusyError();
    }
    this.callsByKey.set(key, calls + 1);
    try {
      await this.enter();
      try {
        return await work();
      } finally {
        this.leave();
      }
    } finally {
      this.forget(key);
    }
  }

  private async enter(): Promise<void> {
    if (this.free > 0) {
      this.free -= 1;
      return;
    }
    if (this.waiting.length >= this.limits.waiting) {
      throw new SlotsBusyError();
    }
    await new Promise<void>((resolve, reject) => {
      const call: WaitingCall = {
        deadline: performance.now() + this.limits.waitMs,
        start: () => {
          clearTimeout(timer);
          resolve();
        },
        refuse: () => {
          clearTimeout(timer);
          reject(new SlotsBusyError());
        },
      };
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(call), 1);
        call.refuse();
      }, this.limits.waitMs);
      this.waiting.push(call);
    });
  }

  private leave(): void {
    for (let next = this.waiting.shift(); next; next = this.waiting.shift()) {
      // While the event loop is blocked no timer runs, so a call here can be too late already.
      if (performance.now() < next.deadline) {
        // The place goes straight to the next one, so a new call cannot take it in between.
        next.start();
        return;
      }
      next.refuse();
    }
    this.free += 1;
  }

  private forget(key: Key): void {
    const calls = this.callsByKey.get(key) ?? 0;
    if (calls > 1) {
      this.callsByKey.set(key, calls - 1);
    } else {
      this.callsByKey.delete(key);
    }
  }
}
