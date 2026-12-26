import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { EML_VIEW_MAX_BYTES, readEmlBody } from '../src/read-eml-body.js';

const emlOf = (...lines: string[]) => Buffer.from(lines.join('\r\n'), 'utf8');

describe('T02-14 readEmlBody', () => {
  it('a mail with only text/plain has no HTML', async () => {
    const body = await readEmlBody(
      emlOf('Content-Type: text/plain; charset=utf-8', '', 'line 1', 'line 2'),
    );
    expectSafe(body.html === '', 'no HTML expected');
    expectSafe(body.text.trim() === 'line 1\nline 2', 'the text is different');
    expect(body.truncated).toBe(false);
  });

  it('a mail with only HTML gets no text made from it', async () => {
    const body = await readEmlBody(emlOf('Content-Type: text/html', '', '<p>line 1</p>'));
    expectSafe(body.html.trim() === '<p>line 1</p>', 'the HTML is different');
    expectSafe(body.text === '', 'no text expected');
  });

  it('a mail without any part is empty', async () => {
    const body = await readEmlBody(emlOf('Subject: s', '', ''));
    expectSafe(body.html === '' && body.text.trim() === '', 'nothing expected');
    expect(body.truncated).toBe(false);
  });

  it.each(['plain', 'html'])('text/%s is normalized to NFC', async (type) => {
    const nfc = 'Đang xử lý lỗi';
    const { html, text } = await readEmlBody(
      emlOf(
        `Content-Type: text/${type}; charset=utf-8`,
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(nfc.normalize('NFD')).toString('base64'),
      ),
    );
    expectSafe((type === 'html' ? html : text).trim() === nfc, 'the text is not NFC');
  });
});

describe('T02-10 readEmlBody on a mail of 31 MB', { timeout: 60_000 }, () => {
  it('reads the body and stops after the first 5 000 000 bytes', async () => {
    const attachment = Buffer.alloc(31_000_000, `${'A'.repeat(76)}\r\n`);
    const raw = Buffer.concat([
      emlOf(
        'Content-Type: multipart/mixed; boundary=b',
        '',
        '--b',
        'Content-Type: text/html',
        '',
        '<p>The body</p>',
        '--b',
        'Content-Type: application/octet-stream',
        'Content-Disposition: attachment; filename=a.bin',
        'Content-Transfer-Encoding: base64',
        '',
        '',
      ),
      attachment,
      emlOf('', '--b', 'Content-Type: text/html', '', '<p>After the limit</p>', '--b--', ''),
    ]);
    const { html, truncated } = await readEmlBody(raw);
    expectSafe(html.includes('The body'), 'the body is missing');
    expectSafe(!html.includes('After the limit'), 'the whole mail was read');
    expect(truncated).toBe(true);
  });

  it('a mail of exactly the limit is whole', async () => {
    const raw = Buffer.alloc(EML_VIEW_MAX_BYTES, 'a\r\n');
    raw.write('Content-Type: text/plain\r\n\r\n');
    expect((await readEmlBody(raw)).truncated).toBe(false);
  });

  it('keeps the bytes just before the limit and none of the ones after it', async () => {
    const raw = Buffer.alloc(2 * EML_VIEW_MAX_BYTES, 'a\r\n');
    raw.write('Content-Type: text/plain\r\n\r\nSTART');
    raw.write('BEFORE', EML_VIEW_MAX_BYTES - 6);
    raw.write('BEHIND', EML_VIEW_MAX_BYTES);
    raw.write('END', raw.byteLength - 3);
    const { text, truncated } = await readEmlBody(raw);
    expectSafe(text.startsWith('START'), 'the start is missing');
    expectSafe(text.trimEnd().endsWith('BEFORE'), 'the text does not end at the limit');
    expectSafe(!text.includes('BEHIND') && !text.includes('END'), 'more than the limit was read');
    expect(truncated).toBe(true);
  });
});

describe('readEmlBody on nested parts', () => {
  /** Parts inside each other, with the text in the innermost one. */
  const nested = (levels: number, type = 'multipart/mixed') =>
    emlOf(
      ...Array.from({ length: levels }, (_, i) => [
        `Content-Type: ${type}; boundary=b${i}`,
        '',
        `--b${i}`,
      ]).flat(),
      'Content-Type: text/plain',
      '',
      'innermost',
      '',
    );
  const outcomeOf = async (raw: Buffer) => {
    try {
      return (await readEmlBody(raw)).text.trim() === 'innermost' ? 'read' : 'another text';
    } catch (err) {
      return err instanceof Error && err.message === 'EML_TOO_MANY_PARTS' ? 'refused' : 'other';
    }
  };

  it('reads 50 levels and refuses 51, in any case of the type', async () => {
    expect(await outcomeOf(nested(50))).toBe('read');
    expect(await outcomeOf(nested(51))).toBe('refused');
    expect(await outcomeOf(nested(51, 'MultiPart/Mixed'))).toBe('refused');
  });

  it('refuses 900 levels in 5 MB before parsing them', async () => {
    const raw = Buffer.concat([nested(900), Buffer.alloc(5_000_000, 'a\r\n')]);
    const start = performance.now();
    expect(await outcomeOf(raw)).toBe('refused');
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('counts only the part of the file that is read', async () => {
    const raw = Buffer.alloc(EML_VIEW_MAX_BYTES + 2_000, 'multipart/');
    raw.fill('a\r\n', 0, EML_VIEW_MAX_BYTES);
    raw.write('Content-Type: text/plain\r\n\r\n');
    expect((await readEmlBody(raw)).truncated).toBe(true);
  });
});
