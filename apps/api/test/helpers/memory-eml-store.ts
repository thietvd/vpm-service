import { EmlStoreError, type EmlStore, type StoredFile } from '../../src/storage/eml-store.js';

// The real-server build compiles this file, so it must not import anything outside `apps/api`.

export class MemoryEmlStore implements EmlStore {
  readonly stored = new Map<string, Buffer>();
  puts = 0;
  gets = 0;
  deletes = 0;
  failing = false;
  /** The keys that only `delete` refuses. */
  readonly undeletable = new Set<string>();
  /** What `list` says about a key; now, when it is not here. */
  readonly modifiedAt = new Map<string, Date>();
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

  delete(key: string): Promise<void> {
    this.deletes += 1;
    if (this.failing || this.undeletable.has(key)) {
      return Promise.reject(new Error(`cannot delete ${key} of tms.alerts@example.com`));
    }
    this.stored.delete(key);
    return Promise.resolve();
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- as the interface wants it
  async *list(prefix: string): AsyncGenerator<StoredFile> {
    if (this.failing) {
      throw new Error(`cannot list ${prefix} of tms.alerts@example.com`);
    }
    for (const key of [...this.stored.keys()].sort()) {
      if (key.startsWith(prefix)) {
        yield { key, modifiedAt: this.modifiedAt.get(key) ?? new Date() };
      }
    }
  }
}
