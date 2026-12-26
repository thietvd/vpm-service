import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { readHeaders } from '@vpm/email-parser';
import type { MailSource, SourceMail } from './mail-source.js';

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

/** Reads the `.eml` files of one directory, in file name order. For tests only. */
export class FileMailSource implements MailSource {
  constructor(private readonly dir: string) {}

  async *list(): AsyncIterable<SourceMail> {
    const names = (await readdir(this.dir)).filter((name) => name.endsWith('.eml')).sort();
    for (const name of names) {
      const file = path.join(this.dir, name);
      const headerBlock = splitHeaderBlock(await readFile(file));
      const { headers } = await readHeaders(headerBlock);
      yield {
        sourceId: `file:${name}`,
        threadId: null,
        receivedAt: headers.date ?? (await stat(file)).mtime,
        headerBlock,
        fetchRaw: () => readFile(file),
      };
    }
  }
}
