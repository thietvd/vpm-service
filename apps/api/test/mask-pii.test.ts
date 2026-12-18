import { DrizzleQueryError } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { AppLogger, maskPii, sanitizeForLog } from '../src/common/mask-pii.js';

describe('maskPii', () => {
  it('masks Vietnamese phone numbers and email addresses', () => {
    expect(maskPii('gọi 0900 000 123 hoặc a.b@example.com')).toBe('gọi [phone] hoặc [email]');
  });

  it('masks +84, hyphenated, dotted and landline area-code phone formats', () => {
    expect(maskPii('+84900000123')).toBe('[phone]');
    expect(maskPii('090-000-0123')).toBe('[phone]');
    expect(maskPii('090.000.0123')).toBe('[phone]');
    expect(maskPii('(024) 0000 0123')).toBe('[phone]');
    expect(maskPii('(0236) 000 0123')).toBe('[phone]');
    expect(maskPii('gọi (024) 0000 0123 hoặc (0236) 000 0123')).toBe('gọi [phone] hoặc [phone]');
  });

  it('preserves INC codes and ISO timestamps', () => {
    expect(maskPii('INC000123456')).toBe('INC000123456');
    expect(maskPii('at 2026-12-12 08:30:00 and 2026-12-12T08:30:00+07:00')).toBe(
      'at 2026-12-12 08:30:00 and 2026-12-12T08:30:00+07:00',
    );
  });

  it('masks email containing digits as [email]', () => {
    expect(maskPii('mail user0900000123@example.com')).toBe('mail [email]');
  });

  it.each([
    [
      'plus, multiple dots, multi-level subdomain, uppercase',
      ['First.Middle.Last+Tag', 'Sub.Dept.Example.COM'].join('@'),
      '[email]',
    ],
    ['deep subdomain with plus', ['user+tag', 'a.b.c.example.com'].join('@'), '[email]'],
    ['RFC 5322 atext bang (!)', ['name!', 'sub.example.com'].join('@'), '[email]'],
    ['RFC 5322 atext hash (#)', ['a#b', 'x.vn'].join('@'), '[email]'],
    ['RFC 5322 atext dollar ($)', 'user$tag@example.com', '[email]'],
    ['RFC 5322 atext ampersand (&)', ['first&last', 'sub.example.com'].join('@'), '[email]'],
    ['RFC 5322 atext apostrophe inside local part', ["O'Brien", 'x.com'].join('@'), '[email]'],
    [
      'RFC 5322 atext remaining symbols (* = ? ^ _ ` { | } ~)',
      ["u!#$&'*=?^_`{|}~1", 'sub.example.com'].join('@'),
      '[email]',
    ],
    ['Unicode precomposed local and domain', ['nguyễn.văn', 'tênmiền.vn'].join('@'), '[email]'],
    ['Unicode combining mark in local part', ['e\u0301', 'b.vn'].join('@'), '[email]'],
    ['Unicode combining mark in domain label', ['a', 'e\u0301.vn'].join('@'), '[email]'],
    ['lowercase punycode TLD', ['user', 'sub.xn--p1ai'].join('@'), '[email]'],
    ['uppercase punycode TLD', ['a', 'b.XN--P1AI'].join('@'), '[email]'],
    ['alphanumeric TLD starting with letter', ['user', 'sub.tld2'].join('@'), '[email]'],
    ['alphanumeric TLD starting with digit', ['a', 'b.3com'].join('@'), '[email]'],
    ['parentheses preserved', `(${['a', 'b.vn'].join('@')})`, '([email])'],
    ['trailing comma preserved', `${['a', 'b.vn'].join('@')},`, '[email],'],
    ['angle brackets preserved', `<${['a', 'b.vn'].join('@')}>`, '<[email]>'],
    [
      'trailing sentence period preserved',
      `Sent to ${['a', 'b.vn'].join('@')}.`,
      'Sent to [email].',
    ],
    ['single quotes preserved around email', `'${['a', 'b.vn'].join('@')}'`, "'[email]'"],
    ['leading dot not swallowed', `.${['a', 'b.vn'].join('@')}`, '.[email]'],
    ['leading dots and apostrophe preserved', `..'${['a', 'b.vn'].join('@')}`, "..'[email]"],
    [
      'multiple emails separated by space',
      `${['a', 'b.vn'].join('@')} ${['a', 'c.vn'].join('@')}`,
      '[email] [email]',
    ],
    [
      'adjacent single-quoted emails',
      `'${['a', 'b.vn'].join('@')}''${['c', 'd.vn'].join('@')}'`,
      "'[email]''[email]'",
    ],
    [
      'emails separated by an apostrophe',
      `${['a', 'b.vn'].join('@')}'${['c', 'd.vn'].join('@')}`,
      "[email]'[email]",
    ],
    [
      'emails separated by a dot',
      `${['a', 'b.vn'].join('@')}.${['c', 'd.vn'].join('@')}`,
      '[email].[email]',
    ],
    [
      'emails separated by two dots',
      `${['a', 'b.vn'].join('@')}..${['c', 'd.vn'].join('@')}`,
      '[email]..[email]',
    ],
    [
      'double quotes and JSON preserved',
      `{"email":"${['name!', 'sub.example.com'].join('@')}"}`,
      '{"email":"[email]"}',
    ],
    [
      'path prefix separated by slash preserved',
      `/var/log/${['agent', 'release.v2'].join('@')}`,
      '/var/log/[email]',
    ],
  ])('masks email case: %s', (_label, input, expected) => {
    expect(maskPii(input)).toBe(expected);
  });

  it.each([
    ['landline adjacent to slash-separated email', `(024) 0000 0123/${['a', 'b.vn'].join('@')}`],
    ['mobile adjacent to slash-separated email', `0900000123/${['a', 'b.vn'].join('@')}`],
  ])('masks phone adjacent to email without leaking digits: %s', (_label, input) => {
    const masked = maskPii(input);
    expect(masked).toBe('[phone]/[email]');
    expect(masked).not.toContain('0123');
  });

  it.each([
    ['missing domain', 'abc@'],
    ['missing local part', '@example.com'],
    ['host without dot', 'user@host'],
    ['trailing dot without TLD', 'user@domain.'],
    ['leading dot in domain', ['user', '.example.com'].join('@')],
    ['double @', 'foo@@example.com'],
    ['single-char TLD', ['a.b', 'c.d'].join('@')],
    ['trailing apostrophe before @', ["a'", 'b.vn'].join('@')],
    ['all-digit TLD', ['a', 'b.123'].join('@')],
    ['non-final alphanumeric label followed by all-digit TLD', ['a', 'b.3com.123'].join('@')],
    ['semver package specs', 'pkg@1.2.3 and lodash@4.17.21'],
    ['GitHub Action tag', 'actions/checkout@v7'],
  ])('does not mask non-email string: %s', (_label, input) => {
    expect(maskPii(input)).toBe(input);
  });

  it('stays linear-time across repeated adversarial dot/apostrophe/domain inputs (50x < 250ms)', () => {
    const email = ['a', 'b.vn'].join('@');
    const adjacentEmails = [`'${email}'`.repeat(220), `${email}.`.repeat(285)];
    const adversarialInputs = [
      'a.'.repeat(1000),
      "a'".repeat(1000),
      '.a'.repeat(1000),
      `x@${'a.'.repeat(999)}`,
      ...adjacentEmails,
    ];
    for (const input of adversarialInputs) {
      const start = performance.now();
      for (let i = 0; i < 50; i += 1) {
        maskPii(input);
      }
      const elapsed = performance.now() - start;
      expect(elapsed).toBeLessThan(250);
    }
    for (const input of adjacentEmails) {
      expect(maskPii(input)).not.toContain('@');
    }
  });

  it('sanitizes messages in AppLogger', () => {
    const lines: string[] = [];
    const logger = new AppLogger('Test', {
      write: (line) => {
        lines.push(line);
      },
    });
    logger.log('user a.b@example.com phone 0900 000 123');
    logger.error(new Error('failed for +84900000123'));
    expect(lines.join('\n')).not.toContain('a.b@example.com');
    expect(lines.join('\n')).not.toContain('0900 000 123');
    expect(lines.join('\n')).not.toContain('+84900000123');
    expect(lines.join('\n')).toContain('[email]');
    expect(lines.join('\n')).toContain('[phone]');
  });

  it('strips SQL params and cause message/detail/hint/where from DrizzleQueryError while keeping SQL and safe DB metadata', () => {
    const lines: string[] = [];
    const logger = new AppLogger('Test', {
      write: (line) => {
        lines.push(line);
      },
    });
    const pgCause = Object.assign(
      new Error('invalid input syntax for type integer: "s3cr3t-token"'),
      {
        code: '22P02',
        severity: 'ERROR',
        detail: 'Key (x)=(s3cr3t-token)',
        hint: 'secret-hint-value',
        where: 'secret-where-value',
        constraint: 'audit_log_source_check',
        table: 'audit_log',
        column: 'source',
        schema: 'public',
      },
    );
    const err = new DrizzleQueryError(
      'INSERT INTO "user_session" ("token_hash") VALUES ($1)',
      ['a\ns3cr3t-token', '0900000123'],
      pgCause,
    );

    logger.error(err);
    const logged = lines.join('\n');
    expect(logged).not.toContain('s3cr3t-token');
    expect(logged).not.toContain('params:');
    expect(logged).not.toContain('invalid input syntax');
    expect(logged).not.toContain('Key (x)');
    expect(logged).not.toContain('secret-hint-value');
    expect(logged).not.toContain('secret-where-value');
    expect(logged).toContain('INSERT INTO "user_session" ("token_hash") VALUES ($1)');
    expect(logged).toContain('22P02');
    expect(logged).toContain('audit_log_source_check');
    expect(logged).toContain('audit_log');
  });

  it('strips multiline params block from string messages and generic Error wrapping Drizzle text', () => {
    const lines: string[] = [];
    const logger = new AppLogger('Test', {
      write: (line) => {
        lines.push(line);
      },
    });

    logger.error('Failed query: SELECT 1\nparams: a\ns3cr3t-line2\ns3cr3t-line3');
    logger.error(new Error('Failed query: SELECT 2\nparams: first\ns3cr3t-wrapped\n    at fake'));

    const logged = lines.join('\n');
    expect(logged).toContain('Failed query: SELECT 1');
    expect(logged).toContain('Failed query: SELECT 2');
    expect(logged).not.toContain('params:');
    expect(logged).not.toContain('s3cr3t-line2');
    expect(logged).not.toContain('s3cr3t-line3');
    expect(logged).not.toContain('s3cr3t-wrapped');
    expect(logged).not.toContain('at fake');
  });

  it('sanitizes plain objects with query+params and replaces cause with safe PG metadata', () => {
    const input = {
      query: 'SELECT $1',
      params: ['s3cr3t-token'],
      cause: {
        code: '22P02',
        severity: 'ERROR',
        message: 'invalid input syntax for type integer: "s3cr3t-token"',
        detail: 'Key (x)=(s3cr3t-token)',
      },
    };

    const sanitized = sanitizeForLog(input);
    const json = JSON.stringify(sanitized);
    expect(json).not.toContain('s3cr3t-token');
    expect(json).not.toContain('invalid input syntax');
    expect(json).not.toContain('Key (x)');
    expect(json).toContain('22P02');
    expect(json).toContain('SELECT $1');
  });

  it('sanitizes raw PostgreSQL DatabaseError without leaking message/detail/hint/where', () => {
    const rawPgErr = Object.assign(
      new Error('invalid input syntax for type integer: "s3cr3t-token"'),
      {
        name: 'DatabaseError',
        code: '22P02',
        severity: 'ERROR',
        detail: 'Key (x)=(s3cr3t-token)',
        constraint: 'c1',
      },
    );

    const sanitized = sanitizeForLog(rawPgErr) as Error;
    expect(sanitized).toBeInstanceOf(Error);
    expect(sanitized.name).toBe('DatabaseError');
    expect(sanitized.message).not.toContain('s3cr3t-token');
    expect(sanitized.message).toContain('22P02');
    expect(sanitized.message).toContain('c1');
    expect(sanitized.stack ?? '').not.toContain('s3cr3t-token');
    expect(sanitized.stack ?? '').toContain('22P02');
    expect(sanitized.stack ?? '').toContain('c1');
  });

  it('keeps normal non-PG Error message masked with maskPii', () => {
    const sanitized = sanitizeForLog(new Error('gọi a.b@example.com')) as Error;
    expect(sanitized).toBeInstanceOf(Error);
    expect(sanitized.message).toBe('gọi [email]');
  });

  it('sanitizes plain query object and raw PG error when logged via AppLogger', () => {
    const lines: string[] = [];
    const logger = new AppLogger('Test', {
      write: (line) => {
        lines.push(line);
      },
    });

    logger.error({
      query: 'SELECT $1',
      params: ['s3cr3t-token'],
      cause: {
        code: '22P02',
        severity: 'ERROR',
        message: 'invalid input syntax for type integer: "s3cr3t-token"',
        detail: 'Key (x)=(s3cr3t-token)',
      },
    });
    logger.error(
      Object.assign(new Error('invalid input syntax for type integer: "s3cr3t-token"'), {
        name: 'DatabaseError',
        code: '22P02',
        severity: 'ERROR',
        detail: 'Key (x)=(s3cr3t-token)',
        constraint: 'c1',
      }),
    );

    const logged = lines.join('\n');
    expect(logged).not.toContain('s3cr3t-token');
    expect(logged).toContain('22P02');
    expect(logged).toContain('c1');
  });

  it('truncates oversized inputs before running regexes so adversarial strings finish in < 200ms', () => {
    const start1 = performance.now();
    const out1 = maskPii('a'.repeat(200_000));
    const elapsed1 = performance.now() - start1;
    expect(elapsed1).toBeLessThan(200);
    expect(out1.endsWith('…[truncated]')).toBe(true);
    expect(out1.length).toBeLessThanOrEqual(2000 + '…[truncated]'.length);

    const start2 = performance.now();
    const out2 = maskPii(`a@${'a.'.repeat(100_000)}`);
    const elapsed2 = performance.now() - start2;
    expect(elapsed2).toBeLessThan(200);
    expect(out2.endsWith('…[truncated]')).toBe(true);
    expect(out2.length).toBeLessThanOrEqual(2000 + '…[truncated]'.length);
  });

  it('does not leak partial email or phone straddling the 2000-char boundary across offsets 0..30', () => {
    const email = 'user.test@example.com';
    const phone = '0900001234';
    const phoneFourDigitChunks: string[] = [];
    for (let i = 0; i <= phone.length - 4; i += 1) {
      phoneFourDigitChunks.push(phone.slice(i, i + 4));
    }

    for (let offset = 0; offset <= 30; offset += 1) {
      const emailInputWithSep = `${'a'.repeat(2000 - offset - 1)} ${email} ${'b'.repeat(50)}`;
      const emailOutWithSep = maskPii(emailInputWithSep);
      expect(emailOutWithSep.endsWith('…[truncated]')).toBe(true);
      expect(emailOutWithSep).not.toContain('user.test');
      expect(emailOutWithSep).not.toContain('example');
      expect(emailOutWithSep).not.toContain('@');

      const emailInputNoSep = `${'a'.repeat(2000 - offset)}${email}${'b'.repeat(50)}`;
      const emailOutNoSep = maskPii(emailInputNoSep);
      expect(emailOutNoSep.endsWith('…[truncated]')).toBe(true);
      expect(emailOutNoSep).not.toContain('user.test');
      expect(emailOutNoSep).not.toContain('example');
      expect(emailOutNoSep).not.toContain('@');

      const phoneInputWithSep = `${'a'.repeat(2000 - offset - 1)}/${phone}/${'b'.repeat(50)}`;
      const phoneOutWithSep = maskPii(phoneInputWithSep);
      expect(phoneOutWithSep.endsWith('…[truncated]')).toBe(true);
      for (const chunk of phoneFourDigitChunks) {
        expect(phoneOutWithSep).not.toContain(chunk);
      }

      const phoneInputNoSep = `${'a'.repeat(2000 - offset)}${phone}${'b'.repeat(50)}`;
      const phoneOutNoSep = maskPii(phoneInputNoSep);
      expect(phoneOutNoSep.endsWith('…[truncated]')).toBe(true);
      for (const chunk of phoneFourDigitChunks) {
        expect(phoneOutNoSep).not.toContain(chunk);
      }
    }
  });

  it('preserves exact masking behavior for strings <= 2000 characters and handles heavily masked >2000 inputs', () => {
    const suffix = ' user.test@example.com 0900001234';
    const exact2000 = `${'z'.repeat(2000 - suffix.length)}${suffix}`;
    expect(exact2000.length).toBe(2000);
    const outExact = maskPii(exact2000);
    expect(outExact).toBe(`${'z'.repeat(2000 - suffix.length)} [email] [phone]`);
    expect(outExact.endsWith('…[truncated]')).toBe(false);

    // >2000 chars of long emails whose masked output is shorter than the 300-char safety margin
    const longEmail = `${'a'.repeat(180)}@example.com`;
    const manyEmails = Array.from({ length: 12 }, () => longEmail).join(' ');
    expect(manyEmails.length).toBeGreaterThan(2000);
    const outMany = maskPii(manyEmails);
    expect(outMany).toBe('…[truncated]');
  });
});
