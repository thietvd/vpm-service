import { describe, expect, it } from 'vitest';
import { hasForbiddenContactData, isValidSignaturePath } from '../src/index.js';

describe('hasForbiddenContactData', () => {
  it('allows @example.com emails and masked phones', () => {
    expect(hasForbiddenContactData('Liên hệ support@example.com, số 09xx xxx 123')).toBe(false);
    expect(hasForbiddenContactData('a@example.com,b@example.com;c@EXAMPLE.COM.')).toBe(false);
    expect(hasForbiddenContactData('Error @ line 10, mã 123456')).toBe(false);
  });

  it('allows display specifications and @ without an adjacent local part or dotted host', () => {
    expect(hasForbiddenContactData('LCD 1920x1080 @59.94Hz')).toBe(false);
    expect(hasForbiddenContactData('@example.org, @example.net')).toBe(false);
    expect(hasForbiddenContactData('LCD@60Hz')).toBe(false);
    expect(hasForbiddenContactData('LCD 1920x1080 @59.94Hz,thư@example.com')).toBe(false);
  });

  it('still detects forbidden addresses after a standalone @ or an allowed address', () => {
    expect(hasForbiddenContactData('LCD 1920x1080 @59.94Hz,thư@example.org')).toBe(true);
    expect(hasForbiddenContactData('a@example.com,ư@example.org')).toBe(true);
    expect(hasForbiddenContactData('a@example.com,𐐀@example.org')).toBe(true);
    expect(hasForbiddenContactData('a@example.com,x+@example.org')).toBe(true);
  });

  it('rejects non-@example.com emails including separated lists and Unicode local parts', () => {
    expect(hasForbiddenContactData('a@example.com,b@example.org')).toBe(true);
    expect(hasForbiddenContactData('a@example.com;b@example.net')).toBe(true);
    expect(hasForbiddenContactData('a@example.com/b@example.org')).toBe(true);
    expect(hasForbiddenContactData('(user@example.org)')).toBe(true);
    expect(hasForbiddenContactData('thư@example.org')).toBe(true);
    expect(hasForbiddenContactData(['user', 'sub.example.com'].join('@'))).toBe(true);
  });

  it('rejects unmasked 10-11 digit phone numbers', () => {
    expect(hasForbiddenContactData('Gọi số 0900000001 ngay')).toBe(true);
  });
});

describe('isValidSignaturePath', () => {
  it('accepts valid SVG paths starting with M/m and containing a non-zero line', () => {
    expect(isValidSignaturePath('M 0 0 L 10 10')).toBe(true);
    expect(isValidSignaturePath('M 0 0 L 10 10 Z')).toBe(true);
    expect(isValidSignaturePath('m 5 5 l 10 0 z')).toBe(true);
  });

  it('rejects paths starting with Z/z or without a non-zero stroke', () => {
    expect(isValidSignaturePath('Z M 0 0 L 10 10')).toBe(false);
    expect(isValidSignaturePath('z M 0 0 L 10 10')).toBe(false);
    expect(isValidSignaturePath('L 10 10')).toBe(false);
    expect(isValidSignaturePath('M 10 10')).toBe(false);
    expect(isValidSignaturePath('M 10 10 L 10 10')).toBe(false);
  });
});
