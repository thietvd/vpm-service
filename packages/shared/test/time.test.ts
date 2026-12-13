import { describe, expect, it } from 'vitest';
import { toVnIso } from '../src/index.js';

describe('toVnIso', () => {
  it('formats UTC timestamp as +07:00 ISO string truncated to seconds', () => {
    expect(toVnIso(new Date('2026-12-12T01:30:00.789Z'))).toBe('2026-12-12T08:30:00+07:00');
  });

  it('rolls date across midnight and year boundary into +07:00', () => {
    expect(toVnIso(new Date('2026-12-31T17:00:00Z'))).toBe('2027-01-01T00:00:00+07:00');
  });

  it('throws on invalid Date', () => {
    expect(() => toVnIso(new Date('not-a-date'))).toThrow();
  });
});
