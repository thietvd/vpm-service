import { DrizzleQueryError } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { AppLogger, maskPii } from '../src/common/mask-pii.js';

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
});
