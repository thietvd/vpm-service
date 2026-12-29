import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  MailTooLargeError,
  readHeadersOrNull,
  storableDate,
  type MailSource,
  type SourceMail,
} from './mail-source.js';

const LF = 0x0a;
const CR = 0x0d;

/** Up to and including the first blank line (`\r\n` or `\n`); the whole message when there is none. */
export function splitHeaderBlock(raw: Buffer): Buffer {
  let lineStart = 0;
  for (;;) {
    const lineEnd = raw.indexOf(LF, lineStart);
    if (lineEnd === -1) {
      return raw;
    }
    const length = lineEnd - lineStart;
    if (length === 0 || (length === 1 && raw[lineStart] === CR)) {
      return raw.subarray(0, lineEnd + 1);
    }
    lineStart = lineEnd + 1;
  }
}

/** The original error holds the path, and a file name may hold an address. */
async function withSafeErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw new Error('MAIL_SOURCE_READ_FAILED');
  }
}

/**
 * Reads the `.eml` files of one directory, in file name order. For tests only: it holds each whole
 * file in memory, so it does not keep the promise of `fetchRaw` about memory.
 */
export class FileMailSource implements MailSource {
  constructor(private readonly dir: string) {}

  async *list(): AsyncIterable<SourceMail> {
    const entries = await withSafeErrors(() => readdir(this.dir, { withFileTypes: true }));
    // `isFile` is false for a symbolic link, which could lead out of the directory.
    const names = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.eml'))
      .map((entry) => entry.name)
      .sort();
    for (const name of names) {
      yield await withSafeErrors(() => this.read(name));
    }
  }

  private async read(name: string): Promise<SourceMail> {
    const file = path.join(this.dir, name);
    const raw = await readFile(file);
    const headerBlock = splitHeaderBlock(raw);
    const read = await readHeadersOrNull(headerBlock);
    return {
      sourceId: `file:${name}`,
      threadId: null,
      receivedAt: storableDate(read?.headers.date ?? null) ?? (await stat(file)).mtime,
      headerBlock,
      // The same bytes as `headerBlock`, even when the file changes later.
      fetchRaw: (maxBytes) =>
        raw.byteLength > maxBytes ? Promise.reject(new MailTooLargeError()) : Promise.resolve(raw),
    };
  }
}
