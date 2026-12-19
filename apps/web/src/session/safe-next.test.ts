import { describe, expect, it } from 'vitest';
import { safeNext } from './safe-next';

const FALLBACK = '/viec-cua-toi';
const ORIGIN = 'http://localhost:4173';

describe('safeNext', () => {
  it('keeps valid internal path with query', () => {
    expect(safeNext('/ticket/5?status=SOLVED', FALLBACK, ORIGIN)).toBe('/ticket/5?status=SOLVED');
  });

  it('normalizes relative dot segments safely', () => {
    expect(safeNext('/ticket/./5', FALLBACK, ORIGIN)).toBe('/ticket/5');
  });

  it('allows paths that only share the /dang-nhap prefix like /dang-nhap-cu', () => {
    expect(safeNext('/dang-nhap-cu', FALLBACK, ORIGIN)).toBe('/dang-nhap-cu');
    expect(safeNext('/dang-nhap-cu?tab=1', FALLBACK, ORIGIN)).toBe('/dang-nhap-cu?tab=1');
  });

  it.each([
    '//evil.example.com',
    'https://evil.example.com',
    '/\\evil',
    '/x\u0000y',
    '/dang-nhap',
    '/dang-nhap/',
    '/dang-nhap/sub',
    '/dang-nhap?next=/',
    '/x/../dang-nhap',
    '/x/..//evil.example.com',
    null,
    '',
  ])('rejects unsafe or empty next value %j and returns fallback', (input) => {
    expect(safeNext(input, FALLBACK, ORIGIN)).toBe(FALLBACK);
  });

  it('strips query string and hash in real mode when stripQuery is true', () => {
    expect(
      safeNext('/khach-hang/5?q=secret&page=2#top', '/tai-khoan', ORIGIN, { stripQuery: true }),
    ).toBe('/khach-hang/5');
    expect(safeNext('/nguoi-dung?search=phone', '/tai-khoan', ORIGIN, { stripQuery: true })).toBe(
      '/nguoi-dung',
    );
    expect(
      safeNext('https://evil.example.com/tai-khoan', '/tai-khoan', ORIGIN, { stripQuery: true }),
    ).toBe('/tai-khoan');
  });
});
