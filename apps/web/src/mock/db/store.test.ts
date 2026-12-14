import { describe, expect, it } from 'vitest';
import { seedData } from './seed';
import { MOCK_DB_KEY, MOCK_DB_VERSION, mockDb } from './store';

const FIXED_ISO = '2026-12-14T15:00:00+07:00';

describe('mockDb store', () => {
  it('saves and loads full MockData as an isolated copy', () => {
    const data = seedData(FIXED_ISO);
    data.session = { user_id: 2, csrf_token: 'tok-abc' };
    mockDb.save(data);

    const loaded = mockDb.load();
    expect(loaded).toEqual(data);
    expect(loaded).not.toBe(data);
    expect(loaded.tickets).toHaveLength(45);

    if (loaded.session) {
      loaded.session.csrf_token = 'mutated';
    }
    loaded.tickets.pop();

    const reloaded = mockDb.load();
    expect(reloaded.session?.csrf_token).toBe('tok-abc');
    expect(reloaded.tickets).toHaveLength(45);
  });

  it('recreates seeded data when stored version is outdated or JSON is corrupt', () => {
    localStorage.setItem(
      MOCK_DB_KEY,
      JSON.stringify({
        version: MOCK_DB_VERSION - 1,
        seeded_at: '2026-01-01T00:00:00+07:00',
        data: { session: { user_id: 1, csrf_token: 'old' } },
      }),
    );

    const recreated = mockDb.load();
    expect(recreated.session).toBeNull();
    expect(recreated.tickets).toHaveLength(45);
    expect(recreated.equipment).toHaveLength(60);

    localStorage.setItem(MOCK_DB_KEY, '{not-valid-json');
    const afterCorrupt = mockDb.load();
    expect(afterCorrupt.session).toBeNull();
    expect(afterCorrupt.tickets).toHaveLength(45);
  });

  it('throws MOCK_STORAGE_FULL and leaves localStorage untouched when exceeding 4 MiB', () => {
    const initial = seedData(FIXED_ISO);
    initial.session = { user_id: 1, csrf_token: 'stable' };
    mockDb.save(initial);
    const rawBefore = localStorage.getItem(MOCK_DB_KEY);

    const oversized = seedData(FIXED_ISO);
    oversized.session = { user_id: 1, csrf_token: 'x'.repeat(4 * 1024 * 1024 + 1024) };
    expect(() => mockDb.save(oversized)).toThrow(/MOCK_STORAGE_FULL/);

    expect(localStorage.getItem(MOCK_DB_KEY)).toBe(rawBefore);
  });

  it('preserves v2 data without counters by deriving counters from max IDs without reseeding', () => {
    const legacy = seedData(FIXED_ISO);
    legacy.session = { user_id: 2, csrf_token: 'keep-v2-session' };
    legacy.tickets[0]!.review_comment = 'Nhận xét đã lưu từ v2 cũ';
    const expectedCounters = { ...legacy.counters };
    const { counters: _dropped, ...legacyWithoutCounters } = legacy;
    void _dropped;

    localStorage.setItem(
      MOCK_DB_KEY,
      JSON.stringify({
        version: MOCK_DB_VERSION,
        seeded_at: FIXED_ISO,
        data: legacyWithoutCounters,
      }),
    );

    const loaded = mockDb.load();
    expect(loaded.session).toEqual({ user_id: 2, csrf_token: 'keep-v2-session' });
    expect(loaded.tickets[0]!.review_comment).toBe('Nhận xét đã lưu từ v2 cũ');
    expect(loaded.counters).toEqual(expectedCounters);

    loaded.counters.part += 1;
    mockDb.save(loaded);
    expect(mockDb.load().counters.part).toBe(expectedCounters.part + 1);
  });

  it('reset restores initial seeded data, clears idempotency, and preserves current session', () => {
    const db = mockDb.load();
    db.session = { user_id: 2, csrf_token: 'keep-me' };
    db.tickets = db.tickets.slice(0, 5);
    db.idempotency.push({
      user_id: 2,
      path: '/api/v1/tickets',
      key: 'k1',
      body_hash: 'h1',
      ticket_id: 1,
      status: 201,
    });
    mockDb.save(db);

    mockDb.reset();
    const after = mockDb.load();
    expect(after.session).toEqual({ user_id: 2, csrf_token: 'keep-me' });
    expect(after.tickets).toHaveLength(45);
    expect(after.idempotency).toEqual([]);
  });
});
