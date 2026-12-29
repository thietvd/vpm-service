import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inspect, isDeepStrictEqual } from 'node:util';
import { filterSource, readEml, readHeaders, TPBANK_TMS_CONFIG } from '@vpm/email-parser';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import {
  FileMailSource,
  splitHeaderBlock,
} from '../../src/modules/m5-tickets/email/file-mail-source.js';
import {
  MailTooLargeError,
  MAX_EML_BYTES,
  type SourceMail,
} from '../../src/modules/m5-tickets/email/mail-source.js';

const HEADERS_B = 'Subject: b\r\n\r\n';
const BODY_B = 'body of b';
const CHANGED_MAIL = 'Subject: changed\r\n\r\nother';
const SECRET_NAME = 'person@example.com';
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
    const block = splitHeaderBlock(Buffer.from(raw));
    expectSafe(block.equals(Buffer.from(expected)), 'wrong header block');
  });
});

describe('FileMailSource', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'vpm-mail-source-'));
    await writeFile(path.join(dir, 'b.eml'), HEADERS_B + BODY_B);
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
    const block = mails[1]!.headerBlock;
    const raw = await mails[1]!.fetchRaw(MAX_EML_BYTES);
    expectSafe(block.equals(Buffer.from(HEADERS_B)), 'wrong header block');
    expectSafe(raw.equals(Buffer.from(HEADERS_B + BODY_B)), 'wrong message');
  });

  it('fetchRaw gives a mail of exactly the limit and refuses one byte more', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'vpm-limit-'));
    try {
      const eml = Buffer.from(HEADERS_B + BODY_B);
      await writeFile(path.join(dir, 'a.eml'), eml);
      for await (const mail of new FileMailSource(dir).list()) {
        expectSafe(
          (await mail.fetchRaw(eml.byteLength)).equals(eml),
          'the limit itself is allowed',
        );
        const refused = await mail.fetchRaw(eml.byteLength - 1).catch((err: unknown) => err);
        expectSafe(refused instanceof MailTooLargeError, 'one byte more must be refused');
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('fetchRaw returns the version that the headers came from', async () => {
    const own = path.join(dir, 'versions');
    await mkdir(own);
    await writeFile(path.join(own, 'v.eml'), HEADERS_B + BODY_B);
    const [mail] = await listAll(own);
    await writeFile(path.join(own, 'v.eml'), CHANGED_MAIL);
    const raw = await mail!.fetchRaw(MAX_EML_BYTES);
    expectSafe(raw.equals(Buffer.from(HEADERS_B + BODY_B)), 'fetchRaw must not read again');
  });

  it('skips what is not a regular file', async () => {
    const own = path.join(dir, 'kinds');
    await mkdir(path.join(own, 'folder.eml'), { recursive: true });
    await writeFile(path.join(own, 'v.eml'), HEADERS_B);
    const mails = await listAll(own).catch(() => []);
    const ids = mails.map((mail) => mail.sourceId);
    expectExactIdSet(ids, ['file:v.eml'], 'listed files');
  });

  // Creating a symbolic link needs a special right on Windows.
  it.skipIf(process.platform === 'win32')('skips a symbolic link', async () => {
    const own = path.join(dir, 'links');
    await mkdir(own);
    await symlink(path.join(dir, 'b.eml'), path.join(own, 'link.eml'));
    expect((await listAll(own)).length).toBe(0);
  });

  it.each(['the file', 'the directory'])('an error about %s has a fixed text', async (kind) => {
    const own = path.join(dir, `gone-${SECRET_NAME}`);
    const list = new FileMailSource(own).list()[Symbol.asyncIterator]();
    if (kind === 'the file') {
      await mkdir(own);
      await writeFile(path.join(own, 'a.eml'), HEADERS_B);
      await writeFile(path.join(own, `b-${SECRET_NAME}.eml`), HEADERS_B);
      await list.next();
      await rm(own, { recursive: true });
    }
    let caught: unknown;
    try {
      await list.next();
    } catch (err) {
      caught = err;
    }
    expectSafe(caught instanceof Error, 'must throw');
    const error = caught as Error;
    expectSafe(error.message === 'MAIL_SOURCE_READ_FAILED', 'the message must be fixed');
    expectSafe(error.cause === undefined, 'must not have a cause');
    const shown = inspect(error, { showHidden: true, depth: null });
    expectSafe(!shown.includes('gone-') && !shown.includes('ENOENT'), 'must not show the path');
  });

  it('T07-01: the header block of all 70 samples reads the same as the whole message', async () => {
    const mails = await listAll(SAMPLES_DIR);
    const files = (await readdir(SAMPLES_DIR)).filter((name) => name.endsWith('.eml'));
    expect([mails.length, files.length]).toEqual([70, 70]);
    for (const mail of mails) {
      const whole = await readEml(await mail.fetchRaw(MAX_EML_BYTES));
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
