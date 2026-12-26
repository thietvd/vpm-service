import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { filterSource, readEml, readHeaders, TPBANK_TMS_CONFIG } from '@vpm/email-parser';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import {
  FileMailSource,
  splitHeaderBlock,
} from '../../src/modules/m5-tickets/email/file-mail-source.js';
import type { SourceMail } from '../../src/modules/m5-tickets/email/mail-source.js';

const SAMPLES_DIR = path.resolve(import.meta.dirname, '../../../../docs/test-emails/emails');

async function listAll(dir: string): Promise<SourceMail[]> {
  const mails: SourceMail[] = [];
  for await (const mail of new FileMailSource(dir).list()) {
    mails.push(mail);
  }
  return mails;
}

describe('splitHeaderBlock', () => {
  it.each([
    ['CRLF', 'A: 1\r\nB: 2\r\n\r\nbody\r\n\r\nmore', 'A: 1\r\nB: 2\r\n\r\n'],
    ['LF', 'A: 1\nB: 2\n\nbody\n\nmore', 'A: 1\nB: 2\n\n'],
    ['mixed, LF blank line first', 'A: 1\r\nB: 2\n\nbody\r\n\r\nmore', 'A: 1\r\nB: 2\n\n'],
    ['blank first line', '\r\nbody', '\r\n'],
    ['no blank line', 'A: 1\r\nB: 2', 'A: 1\r\nB: 2'],
    ['empty', '', ''],
  ])('%s', (_name, raw, expected) => {
    expect(splitHeaderBlock(Buffer.from(raw)).toString()).toBe(expected);
  });
});

describe('FileMailSource', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'vpm-mail-source-'));
    await writeFile(path.join(dir, 'b.eml'), 'Subject: b\r\n\r\nbody of b');
    await utimes(path.join(dir, 'b.eml'), 0, new Date('2026-12-01T00:00:00Z'));
    await writeFile(path.join(dir, 'a.eml'), 'Date: Wed, 09 Dec 2026 10:00:00 +0700\n\nbody of a');
    await writeFile(path.join(dir, 'notes.txt'), 'not a message');
  });

  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('lists .eml files by name; receivedAt is Date, or the file time without one', async () => {
    const mails = await listAll(dir);
    expect(mails.map((m) => [m.sourceId, m.threadId, m.receivedAt.toISOString()])).toEqual([
      ['file:a.eml', null, '2026-12-09T03:00:00.000Z'],
      ['file:b.eml', null, '2026-12-01T00:00:00.000Z'],
    ]);
    expect(mails[1]?.headerBlock.toString()).toBe('Subject: b\r\n\r\n');
    expect((await mails[1]!.fetchRaw()).toString()).toBe('Subject: b\r\n\r\nbody of b');
  });

  it('T07-01: the header block of all 70 samples reads the same as the whole message', async () => {
    const mails = await listAll(SAMPLES_DIR);
    const files = (await readdir(SAMPLES_DIR)).filter((name) => name.endsWith('.eml'));
    expect([mails.length, files.length]).toEqual([70, 70]);
    for (const mail of mails) {
      const whole = await readEml(await mail.fetchRaw());
      const part = await readHeaders(mail.headerBlock);
      expectSafe(isDeepStrictEqual(part.headers, whole.headers), 'T07-01: headers differ');
      expectSafe(isDeepStrictEqual(part.recipients, whole.recipients), 'T07-01: recipients differ');
      expectSafe(
        isDeepStrictEqual(
          filterSource(part.headers, TPBANK_TMS_CONFIG),
          filterSource(whole.headers, TPBANK_TMS_CONFIG),
        ),
        'T07-01: filter results differ',
      );
    }
  });
});
