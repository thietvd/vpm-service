import type { EmlStore } from '../../src/storage/eml-store.js';

// The real-server build compiles this file, so it must not import anything outside `apps/api`.

export class MemoryEmlStore implements EmlStore {
  readonly stored = new Map<string, Buffer>();
  puts = 0;
  gets = 0;
  failing = false;
  /** Runs before each `get` returns, which is between the analysis and the customer lock. */
  duringGet: (() => Promise<unknown>) | null = null;

  put(key: string, eml: Buffer): Promise<void> {
    this.puts += 1;
    if (this.failing) {
      return Promise.reject(new Error(`cannot write ${key} of tms.alerts@example.com`));
    }
    this.stored.set(key, eml);
    return Promise.resolve();
  }

  async get(key: string): Promise<Buffer> {
    this.gets += 1;
    if (this.failing) {
      throw new Error(`cannot read ${key} of tms.alerts@example.com`);
    }
    await this.duringGet?.();
    return this.stored.get(key)!;
  }
}
