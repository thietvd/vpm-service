import { describe, expect, it } from 'vitest';
import { AppLogger, maskPii } from '../src/common/mask-pii.js';

describe('maskPii', () => {
  it('masks Vietnamese phone numbers and email addresses', () => {
    expect(maskPii('gọi 0900 000 123 hoặc a.b@example.com')).toBe('gọi [phone] hoặc [email]');
  });

  it('masks +84 and hyphenated phone formats', () => {
    expect(maskPii('+84900000123')).toBe('[phone]');
    expect(maskPii('090-000-0123')).toBe('[phone]');
    expect(maskPii('090.000.0123')).toBe('[phone]');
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
});
