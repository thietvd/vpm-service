import {
  EmlStoreError,
  type EmlStore,
  type FilePage,
  type ListOptions,
} from '../../src/storage/eml-store.js';

// The real-server build compiles this file, so it must not import anything outside `apps/api`.

export class MemoryEmlStore implements EmlStore {
  readonly stored = new Map<string, Buffer>();
  puts = 0;
  gets = 0;
  deletes = 0;
  failing = false;
  /** Files of one page of `listFiles`. */
  pageSize = 1000;
  /** Set by `put`. A test may change it, and must set it for a file that it adds to `stored` itself. */
  readonly times = new Map<string, Date>();
  /** The keys that only `delete` refuses. */
  readonly undeletable = new Set<string>();
  /** The prefixes that `listDirs` and `listFiles` refuse. */
  readonly unlistable = new Set<string>();
  /** Runs before each `get` returns, which is between the analysis and the customer lock. */
  duringGet: (() => Promise<unknown>) | null = null;
  /** Runs after the file is stored, before `put` returns. */
  duringPut: ((key: string) => Promise<unknown>) | null = null;
  /** Runs before `listDirs` and `listFiles` return what they have already read. */
  duringList: ((prefix: string, signal?: AbortSignal) => Promise<unknown>) | null = null;
  /** Runs after the file is deleted, before `delete` returns. */
  duringDelete: ((key: string) => Promise<unknown>) | null = null;

  async put(key: string, eml: Buffer): Promise<void> {
    this.puts += 1;
    if (this.failing) {
      throw new Error(`cannot write ${key} of tms.alerts@example.com`);
    }
    this.stored.set(key, eml);
    this.times.set(key, new Date());
    await this.duringPut?.(key);
  }

  async get(key: string, { maxBytes = Infinity }: { maxBytes?: number } = {}): Promise<Buffer> {
    this.gets += 1;
    const eml = this.stored.get(key);
    if (this.failing || (eml !== undefined && eml.byteLength > maxBytes)) {
      throw new Error(`cannot read ${key} of tms.alerts@example.com`);
    }
    await this.duringGet?.();
    if (eml === undefined) {
      throw new EmlStoreError('get', { isMissing: true });
    }
    return eml;
  }

  async delete(key: string): Promise<void> {
    this.deletes += 1;
    if (this.failing || this.undeletable.has(key)) {
      throw new Error(`cannot delete ${key} of tms.alerts@example.com`);
    }
    this.stored.delete(key);
    this.times.delete(key);
    await this.duringDelete?.(key);
  }

  async listDirs(prefix: string, signal?: AbortSignal): Promise<string[]> {
    const names = this.keysUnder(prefix).flatMap((key) => {
      const [name, ...rest] = key.slice(prefix.length).split('/');
      return rest.length > 0 ? [name!] : [];
    });
    await this.duringList?.(prefix, signal);
    return [...new Set(names)].sort();
  }

  async listFiles(prefix: string, { cursor = '', signal }: ListOptions = {}): Promise<FilePage> {
    const keys = this.keysUnder(prefix).filter((key) => key > cursor);
    const files = keys
      .slice(0, this.pageSize)
      .map((key) => ({ key, modifiedAt: this.timeOf(key) }));
    await this.duringList?.(prefix, signal);
    return { files, next: keys.length > this.pageSize ? files.at(-1)!.key : null };
  }

  modifiedAt(key: string): Promise<Date | null> {
    return this.failing
      ? Promise.reject(new Error(`cannot check ${key} of tms.alerts@example.com`))
      : Promise.resolve(this.stored.has(key) ? this.timeOf(key) : null);
  }

  private timeOf(key: string): Date {
    const time = this.times.get(key);
    if (time === undefined) {
      // Never the time of the clock: the test would depend on the day it runs.
      throw new Error('a file of the test has no time');
    }
    return time;
  }

  private keysUnder(prefix: string): string[] {
    if (this.failing || this.unlistable.has(prefix)) {
      throw new Error(`cannot list ${prefix} of tms.alerts@example.com`);
    }
    return [...this.stored.keys()].filter((key) => key.startsWith(prefix)).sort();
  }
}
