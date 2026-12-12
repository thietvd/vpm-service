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
});
