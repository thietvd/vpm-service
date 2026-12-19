import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { seedData } from './seed';
import { MOCK_DB_KEY, MOCK_DB_VERSION, mockDb } from './store';

const FIXED_ISO = '2026-12-14T15:00:00+07:00';

/** So bằng sâu theo ngữ nghĩa toEqual (bỏ qua khóa có giá trị undefined, không phụ thuộc thứ tự khóa). */
function isDeepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    const arrA: unknown[] = a;
    const arrB: unknown[] = b;
    for (let i = 0; i < arrA.length; i += 1) {
      const hasA = Object.prototype.hasOwnProperty.call(arrA, i);
      const hasB = Object.prototype.hasOwnProperty.call(arrB, i);
      const valA = hasA ? arrA[i] : undefined;
      const valB = hasB ? arrB[i] : undefined;
      if (hasA !== hasB && (valA !== undefined || valB !== undefined)) return false;
      if (!isDeepEqual(valA, valB)) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(objB, key) &&
      objB[key] !== undefined &&
      isDeepEqual(objA[key], objB[key]),
  );
}

describe('mockDb store', () => {
  it('saves and loads full MockData as an isolated copy', () => {
    const data = seedData(FIXED_ISO);
    data.session = { user_id: 2, csrf_token: 'tok-abc' };
    mockDb.save(data);

    const loaded = mockDb.load();
    expectSafe(isDeepEqual(loaded, data), 'Loaded MockData must equal saved data');
    expectSafe(loaded !== data, 'Loaded MockData must be a separate copy');
    expectSafe(loaded.tickets.length === 45, 'Loaded MockData must have 45 tickets');

    if (loaded.session) {
      loaded.session.csrf_token = 'mutated';
    }
    loaded.tickets.pop();

    const reloaded = mockDb.load();
    expectSafe(
      reloaded.session?.csrf_token === 'tok-abc',
      'Reloaded session must preserve original csrf_token',
    );
    expectSafe(reloaded.tickets.length === 45, 'Reloaded MockData must keep 45 tickets');
  });

  it('recreates v4 seeded data when stored version is legacy v3 with unflagged manual contact', () => {
    expect(MOCK_DB_VERSION).toBe(4);

    const legacyV3Data = seedData(FIXED_ISO);
    legacyV3Data.session = { user_id: 2, csrf_token: 'old-v3-csrf' };
    legacyV3Data.tickets[0]!.contact_name = 'Liên hệ gõ tay cũ v3';
    legacyV3Data.tickets[0]!.contact_phone = '09xx xxx 777';

    localStorage.setItem(
      MOCK_DB_KEY,
      JSON.stringify({
        version: 3,
        seeded_at: FIXED_ISO,
        data: legacyV3Data,
      }),
    );

    const recreated = mockDb.load();
    expectSafe(recreated.session === null, 'Recreated v4 data from v3 must clear session');
    expectSafe(recreated.tickets.length === 45, 'Recreated v4 data from v3 must have 45 tickets');

    const persistedRaw = localStorage.getItem(MOCK_DB_KEY) ?? '';
    expectSafe(
      !persistedRaw.includes('Liên hệ gõ tay cũ v3'),
      'Persisted v4 data must not contain legacy v3 contact name',
    );
    expectSafe(
      !persistedRaw.includes('09xx xxx 777'),
      'Persisted v4 data must not contain legacy v3 contact phone',
    );
    const persisted = JSON.parse(persistedRaw) as { version?: number };
    expect(persisted.version).toBe(4);
  });

  it('recreates v4 seeded data when stored version is legacy v2 (flat equipment/customer/sla shape) or JSON is corrupt', () => {
    expect(MOCK_DB_VERSION).toBeGreaterThanOrEqual(4);

    const legacyV2Envelope = {
      version: 2,
      seeded_at: '2026-12-14T15:00:00+07:00',
      data: {
        session: { user_id: 1, csrf_token: 'old-v2-csrf' },
        counters: { ticket: 1, email: 1, part: 0, file: 0, sign: 0 },
        users: [],
        userBranches: {},
        stations: [],
        catalogs: [],
        customers: [
          {
            id: 1,
            name: 'Ngân hàng A',
            alias: 'NHA',
            active: true,
            signature_stage: 'BOTH',
          },
        ],
        branches: [
          {
            id: 1,
            customer_id: 1,
            name: 'Chi nhánh NHA-MB-01',
            address: 'Số 10 Đường Mẫu',
          },
        ],
        equipment: [
          {
            id: 1,
            serial_no: 'VTM-001',
            terminal_no: '0001',
            equipment_type: 'VTM',
            model: 'VPM-V100',
            customer_id: 1,
            customer_name: 'Ngân hàng A',
            station_id: 1,
            station_name: 'Trạm Miền Bắc',
            branch_id: 1,
            branch_name: 'Chi nhánh NHA-MB-01',
            branch_address: 'Số 10 Đường Mẫu',
            warranty_end: '2027-01-28',
            sla_level_id: 1,
          },
        ],
        slaLevels: [
          {
            id: 1,
            name: 'Service Level A',
            active: true,
            commitments: { without_part: { tat_hours: 4 }, with_part: null },
          },
        ],
        tickets: [],
        emails: [],
        idempotency: [],
      },
    };
    localStorage.setItem(MOCK_DB_KEY, JSON.stringify(legacyV2Envelope));

    const recreated = mockDb.load();
    expectSafe(recreated.session === null, 'Recreated v4 data from v2 must clear session');
    expectSafe(recreated.tickets.length === 45, 'Recreated v4 data from v2 must have 45 tickets');
    expectSafe(
      recreated.equipment.length === 60,
      'Recreated v4 data from v2 must have 60 equipment items',
    );
    expect(recreated.equipment[0]?.customer.name).toBeTruthy();
    expect(recreated.customers[0]?.level).toBe('VIP');
    expect(recreated.customers[0]?.register_address).toBeTruthy();
    expect(recreated.slaLevels[0]?.commitments.without_part?.response_hours).toBeGreaterThan(0);

    // Next load persists upgrades and preserves a distinguishable mutation without reseeding
    const persisted = JSON.parse(localStorage.getItem(MOCK_DB_KEY) ?? '{}') as { version?: number };
    expect(persisted.version).toBe(MOCK_DB_VERSION);
    recreated.tickets[0]!.review_comment = 'Thay đổi sau nâng cấp v3 phải được giữ nguyên';
    mockDb.save(recreated);
    const secondLoad = mockDb.load();
    expectSafe(
      secondLoad.tickets[0]?.review_comment === 'Thay đổi sau nâng cấp v3 phải được giữ nguyên',
      'Second load must preserve updated review_comment',
    );
    expectSafe(
      secondLoad.equipment[0]?.customer.name === recreated.equipment[0]?.customer.name,
      'Second load must preserve first equipment customer name',
    );

    localStorage.setItem(MOCK_DB_KEY, '{not-valid-json');
    const afterCorrupt = mockDb.load();
    expectSafe(
      afterCorrupt.session === null,
      'Data recreated after corrupt JSON must clear session',
    );
    expectSafe(
      afterCorrupt.tickets.length === 45,
      'Data recreated after corrupt JSON must have 45 tickets',
    );
  });

  it('throws MOCK_STORAGE_FULL and leaves localStorage untouched when exceeding 4 MiB', () => {
    const initial = seedData(FIXED_ISO);
    initial.session = { user_id: 1, csrf_token: 'stable' };
    mockDb.save(initial);
    const rawBefore = localStorage.getItem(MOCK_DB_KEY);

    const oversized = seedData(FIXED_ISO);
    oversized.session = { user_id: 1, csrf_token: 'x'.repeat(4 * 1024 * 1024 + 1024) };
    let storageFullThrew = false;
    let storageFullMatched = false;
    try {
      mockDb.save(oversized);
    } catch (error) {
      storageFullThrew = true;
      const message =
        typeof error === 'object' && error !== null && 'message' in error
          ? String(error.message)
          : String(error);
      storageFullMatched = /MOCK_STORAGE_FULL/.test(message);
    }
    expectSafe(
      storageFullThrew && storageFullMatched,
      'Saving oversized MockData must throw MOCK_STORAGE_FULL',
    );

    expectSafe(
      localStorage.getItem(MOCK_DB_KEY) === rawBefore,
      'Failed oversized save must leave localStorage unchanged',
    );
  });

  it('preserves current-version data without counters by deriving counters from max IDs without reseeding', () => {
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
    expectSafe(
      loaded.session !== null &&
        Object.keys(loaded.session).length === 2 &&
        loaded.session.user_id === 2 &&
        loaded.session.csrf_token === 'keep-v2-session',
      'Loaded session must keep user_id and csrf_token with exact keys',
    );
    expectSafe(
      loaded.tickets[0]!.review_comment === 'Nhận xét đã lưu từ v2 cũ',
      'Loaded data without counters must preserve saved review_comment',
    );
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
    expectSafe(
      after.session !== null &&
        Object.keys(after.session).length === 2 &&
        after.session.user_id === 2 &&
        after.session.csrf_token === 'keep-me',
      'Session after reset must keep user_id and csrf_token with exact keys',
    );
    expectSafe(after.tickets.length === 45, 'MockData after reset must have 45 tickets');
    expectSafe(
      Array.isArray(after.idempotency) && after.idempotency.length === 0,
      'MockData after reset must clear idempotency array',
    );
  });
});
