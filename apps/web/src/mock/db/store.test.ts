import { describe, expect, it } from 'vitest';
import { MOCK_DB_KEY, MOCK_DB_VERSION, mockDb } from './store';

describe('mockDb store', () => {
  it('saves and loads data as an isolated copy', () => {
    const data = { session: { user_id: 2, csrf_token: 'tok-abc' } };
    mockDb.save(data);

    const loaded = mockDb.load();
    expect(loaded).toEqual(data);
    expect(loaded).not.toBe(data);

    if (loaded.session) {
      loaded.session.csrf_token = 'mutated';
    }
    expect(mockDb.load().session?.csrf_token).toBe('tok-abc');
  });

  it('recreates data when stored version is outdated or JSON is corrupt', () => {
    localStorage.setItem(
      MOCK_DB_KEY,
      JSON.stringify({
        version: MOCK_DB_VERSION - 1,
        seeded_at: '2026-01-01T00:00:00+07:00',
        data: { session: { user_id: 1, csrf_token: 'old' } },
      }),
    );

    expect(mockDb.load()).toEqual({ session: null });

    localStorage.setItem(MOCK_DB_KEY, '{not-valid-json');
    expect(mockDb.load()).toEqual({ session: null });
  });

  it('throws MOCK_STORAGE_FULL and leaves localStorage untouched when exceeding 4 MiB', () => {
    const initial = { session: { user_id: 1, csrf_token: 'stable' } };
    mockDb.save(initial);
    const rawBefore = localStorage.getItem(MOCK_DB_KEY);

    const hugeToken = 'x'.repeat(4 * 1024 * 1024 + 1024);
    expect(() => mockDb.save({ session: { user_id: 1, csrf_token: hugeToken } })).toThrow(
      /MOCK_STORAGE_FULL/,
    );

    expect(localStorage.getItem(MOCK_DB_KEY)).toBe(rawBefore);
  });

  it('reset preserves current session and updates seeded_at', () => {
    mockDb.save({ session: { user_id: 2, csrf_token: 'keep-me' } });
    mockDb.reset();
    expect(mockDb.load()).toEqual({ session: { user_id: 2, csrf_token: 'keep-me' } });
  });
});
