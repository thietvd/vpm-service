import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readEml } from '../src/read-eml.js';

const SAMPLE_023_URL = new URL(
  '../../../docs/test-emails/emails/sample-023-cdm-assigned.eml',
  import.meta.url,
);

describe('readEml', () => {
  it('parses sample-023-cdm-assigned.eml headers and html body', async () => {
    const raw = readFileSync(SAMPLE_023_URL);
    const mail = await readEml(raw);

    expect(mail.headers.from.toLowerCase()).toContain('support.vhml@tpb.com.vn');
    expect(mail.html).toContain('ATM ID');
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
    expect(mail.html).toBe('');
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
    expect(mail.headers.authenticationResults).toContain('mx-edge.example.com');
    expect(mail.headers.authenticationResults).toContain('dmarc=pass');
  });

  it('normalizes NFD subject and html to NFC', async () => {
    const nfcText = 'Đang xử lý lỗi thiết bị';
    const nfdText = nfcText.normalize('NFD');
    expect(nfdText).not.toBe(nfcText);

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
    expect(mail.headers.subject).toBe(nfcText);
    expect(mail.html).toContain(nfcText);
    expect(mail.html).toBe(mail.html.normalize('NFC'));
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
    expect(mail.headers.inReplyTo).toBe('<parent-001@example.invalid>');
    expect(mail.headers.references).toEqual([
      '<root-001@example.invalid>',
      '<parent-001@example.invalid>',
    ]);
  });
});
