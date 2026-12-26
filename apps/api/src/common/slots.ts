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

/** The call was refused, or waited too long. Its work never started. */
export class SlotsBusyError extends Error {
  constructor() {
    super('SLOTS_BUSY');
  }
}

/** Runs a few calls at the same time; the others wait in the order they came. */
export class Slots<Key> {
  private free: number;
  private readonly waiting: (() => void)[] = [];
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
      const start = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(start), 1);
        reject(new SlotsBusyError());
      }, this.limits.waitMs);
      this.waiting.push(start);
    });
  }

  private leave(): void {
    const next = this.waiting.shift();
    if (next) {
      // The place goes straight to the next one, so a new call cannot take it in between.
      next();
    } else {
      this.free += 1;
    }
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
