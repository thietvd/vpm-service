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
});
