import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { readEml, readHeaders } from '../src/read-eml.js';
import { nested, sideBySide } from './mail-parts.js';

const SAMPLE_023_URL = new URL(
  '../../../docs/test-emails/emails/sample-023-cdm-assigned.eml',
  import.meta.url,
);

// Vitest prints the source lines around a failed assertion, so the addresses stay up here.
const SAMPLE_SENDER = 'support.vhml@tpb.com.vn';
const SUBJECT_ONLY = Buffer.from('Subject: s\r\n\r\n');
const BLANK_MESSAGE_ID = Buffer.from('Message-ID:   \r\nSubject: s\r\n\r\n');
const PARENT_MESSAGE_ID = '<parent-001@example.invalid>';
const ROOT_MESSAGE_ID = '<root-001@example.invalid>';
const NFC_SAMPLE_TEXT = 'Đang xử lý lỗi thiết bị';

const recipientsFixture = {
  block: [
    'From: a@example.com',
    'Cc: C@example.com, one@example.com',
    'To: One <ONE@example.com>, Team: two@example.com, three@example.com;, Name only',
    'To: four@example.com',
    '',
    '',
  ].join('\r\n'),
  expected: 'one@example.com two@example.com three@example.com four@example.com c@example.com',
};
const oddRecipientsFixture = {
  // The encoded local parts are NUL + "a", U+D800 + "a" and U+D801 + "a".
  block: [
    'To: a@example.com, <=?utf-8?B?AGE=?=@example.com>',
    'Cc: <=?utf-16be?B?2AAAYQ==?=@example.com>, <=?utf-16be?B?2AEAYQ==?=@example.com>',
    '',
    '',
  ].join('\r\n'),
  expected: 'a@example.com \ufffda@example.com',
};

describe('readEml', () => {
  it('parses sample-023-cdm-assigned.eml headers and html body', async () => {
    const raw = readFileSync(SAMPLE_023_URL);
    const mail = await readEml(raw);

    expectSafe(mail.headers.from.toLowerCase().includes(SAMPLE_SENDER), 'wrong sender');
    expectSafe(mail.html.includes('ATM ID'), 'the table header is missing');
  });

  it('returns empty html when eml has only text/plain', async () => {
    const raw = Buffer.from(
      [
        'From: TMS Sender <support.vhml@tpb.com.vn>',
        'To: alerts@example.com',
        'Subject: TPBank KPSC plain text only',
        'Date: Wed, 09 Dec 2026 10:00:00 +0700',
        'Content-Type: text/plain; charset=UTF-8',
        '',
        'Plain text warning without HTML part.',
      ].join('\r\n'),
      'utf8',
    );

    const mail = await readEml(raw);
    expectSafe(mail.html === '', 'plain-text email must have empty html');
  });

  it.each([
    ['not a date', 'Date: khong-phai-ngay', null],
    ['a day that does not exist', 'Date: 32 Dec 2026 10:00:00 +0700', null],
    ['empty', 'Date: ', null],
    ['no header', null, null],
    ['valid', 'Date: Wed, 09 Dec 2026 10:00:00 +0700', '2026-12-09T03:00:00.000Z'],
    ['with a comment', 'Date: Wed, 09 Dec 2026 10:00:00 +0700 (ICT)', '2026-12-09T03:00:00.000Z'],
    ['folded', 'Date: Wed, 09 Dec 2026\r\n 10:00:00 +0700', '2026-12-09T03:00:00.000Z'],
  ])('reads Date: %s (#225)', async (_name, header, expected) => {
    const raw = Buffer.from(
      ['From: sender@example.invalid', ...(header === null ? [] : [header]), '', 'x'].join('\r\n'),
    );
    const { headers } = await readEml(raw);
    expect(headers.date?.toISOString() ?? null).toBe(expected);
  });

  it('takes the first (topmost) Authentication-Results header when repeated', async () => {
    const raw = Buffer.from(
      [
        'Authentication-Results: mx-edge.example.com; spf=pass; dkim=pass; dmarc=pass',
        'Authentication-Results: mx-inner.example.com; spf=fail; dkim=fail; dmarc=fail',
        'From: TMS Sender <support.vhml@tpb.com.vn>',
        'To: alerts@example.com',
        'Subject: TPBank KPSC multi auth header',
        'Date: Wed, 09 Dec 2026 10:00:00 +0700',
        'Content-Type: text/plain; charset=UTF-8',
        '',
        'Body',
      ].join('\r\n'),
      'utf8',
    );

    const mail = await readEml(raw);
    const auth = mail.headers.authenticationResults;
    expectSafe(
      typeof auth === 'string' && auth.includes('mx-edge.example.com'),
      'must take topmost Authentication-Results',
    );
    expectSafe(
      typeof auth === 'string' && auth.includes('dmarc=pass'),
      'topmost Authentication-Results must contain dmarc=pass',
    );
  });

  it('normalizes NFD subject and html to NFC', async () => {
    const nfcText = NFC_SAMPLE_TEXT;
    const nfdText = nfcText.normalize('NFD');
    expectSafe(nfdText !== nfcText, 'NFD form must differ from NFC form');

    const encodedSubject = `=?UTF-8?B?${Buffer.from(nfdText, 'utf8').toString('base64')}?=`;
    const raw = Buffer.from(
      [
        'From: TMS Sender <support.vhml@tpb.com.vn>',
        'To: alerts@example.com',
        `Subject: ${encodedSubject}`,
        'Date: Wed, 09 Dec 2026 10:00:00 +0700',
        'Content-Type: text/html; charset=UTF-8',
        '',
        `<p>${nfdText}</p>`,
      ].join('\r\n'),
      'utf8',
    );

    const mail = await readEml(raw);
    expectSafe(mail.headers.subject === nfcText, 'subject must be normalized to NFC');
    expectSafe(mail.html.includes(nfcText), 'html must contain NFC text');
    expectSafe(mail.html === mail.html.normalize('NFC'), 'html must be normalized to NFC');
  });

  it('parses In-Reply-To and References headers', async () => {
    const raw = Buffer.from(
      [
        'From: TMS Sender <support.vhml@tpb.com.vn>',
        'To: alerts@example.com',
        'Subject: TPBank KPSC thread test',
        'Date: Wed, 09 Dec 2026 10:00:00 +0700',
        'In-Reply-To: <parent-001@example.invalid>',
        'References: <root-001@example.invalid> <parent-001@example.invalid>',
        'Content-Type: text/plain; charset=UTF-8',
        '',
        'Reply body',
      ].join('\r\n'),
      'utf8',
    );

    const mail = await readEml(raw);
    expectSafe(mail.headers.inReplyTo === PARENT_MESSAGE_ID, 'inReplyTo must match');
    expectSafe(
      isDeepStrictEqual(mail.headers.references, [ROOT_MESSAGE_ID, PARENT_MESSAGE_ID]),
      'references must match',
    );
  });

  it('T07-11 recipients: To then Cc, groups included, lowercase, no duplicates', async () => {
    const { block, expected } = recipientsFixture;
    const { recipients } = await readHeaders(Buffer.from(block, 'utf8'));
    expectSafe(recipients.join(' ') === expected, 'T07-11: wrong recipients');
  });

  it('T07-11 recipients that only differ in a NUL or a lone surrogate are one', async () => {
    const { block, expected } = oddRecipientsFixture;
    const { recipients } = await readHeaders(Buffer.from(block, 'utf8'));
    expectSafe(recipients.join(' ') === expected, 'T07-11: clean before removing duplicates');
  });

  it('T07-11 no recipients without To and Cc', async () => {
    const { recipients } = await readHeaders(SUBJECT_ONLY);
    expectSafe(recipients.length === 0, 'T07-11: no recipients expected');
  });

  it.each([
    ['attachment', true],
    ['inline', false],
  ])('T07-11 hasAttachment for a text part marked %s', async (disposition, expected) => {
    const raw = [
      'Content-Type: multipart/mixed; boundary=b',
      '',
      '--b',
      'Content-Type: text/plain',
      '',
      'body',
      '--b',
      'Content-Type: text/plain',
      `Content-Disposition: ${disposition}${expected ? '; filename=a.txt' : ''}`,
      '',
      'more',
      '--b--',
      '',
    ].join('\r\n');
    expect((await readEml(Buffer.from(raw))).hasAttachment).toBe(expected);
  });

  it('gives a null messageId when the header is blank', async () => {
    const { headers } = await readHeaders(BLANK_MESSAGE_ID);
    expectSafe(headers.messageId === null, 'a blank Message-ID must be null');
  });
});

describe('#240 readEml reads at most 100 parts', () => {
  const outcomeOf = async (raw: Buffer) => {
    try {
      await readEml(raw);
      return 'read';
    } catch (err) {
      return err instanceof Error && 'code' in err && err.code === 'EMAXLEN' ? 'refused' : 'other';
    }
  };

  it.each([
    ['inside each other', (parts: number) => nested(parts, undefined, 'text/html')],
    ['next to each other', (parts: number) => sideBySide(parts, 'text/html')],
  ])('reads 100 and refuses 101: %s', async (_name, mailOf) => {
    const { html } = await readEml(mailOf(100));
    expectSafe(html.trim().endsWith('innermost'), 'the last part must be read');
    expect(await outcomeOf(mailOf(101))).toBe('refused');
  });
});
