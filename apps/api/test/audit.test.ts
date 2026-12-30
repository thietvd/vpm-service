import { asc, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafeEqual } from '../../web/test/helpers/safe-expect.js';
import { actorFrom, callerFrom, loginClientType } from '../src/common/request-context.js';
import { auditDiff } from '../src/modules/m1-platform/core/audit-diff.js';
import { AuditService } from '../src/modules/m1-platform/core/audit.service.js';
import { auditLog } from '../src/modules/m1-platform/schema.js';
import { createTestDb, type TestDb } from './helpers/test-db.js';
import { expectSafe } from '../../web/e2e/helpers-core.js';

describe('auditDiff', () => {
  it('emits one row per non-null field on create and ignores metadata fields', () => {
    const rows = auditDiff('customer', 7, null, {
      id: 7,
      name: 'A',
      alias: null,
      created_at: new Date('2026-12-12T00:00:00Z'),
      created_by: 1,
      updated_at: new Date('2026-12-12T00:00:00Z'),
      updated_by: 1,
    });

    expectSafeEqual(
      rows,
      [
        {
          entity: 'customer',
          entity_id: '7',
          field: 'name',
          old_value: null,
          new_value: 'A',
        },
      ],
      'auditDiff create must emit expected name row',
    );
  });

  it('always masks password_hash and bios_password_enc even without secretFields, and supports extra secretFields', () => {
    const rows = auditDiff(
      'equipment',
      1,
      { password_hash: 'old-hash', bios_password_enc: 'old-enc', api_key: 'k1', name: 'Same' },
      { password_hash: 'new-hash', bios_password_enc: 'new-enc', api_key: 'k2', name: 'Same' },
      { secretFields: ['api_key'] },
    );

    expectSafeEqual(
      rows,
      [
        {
          entity: 'equipment',
          entity_id: '1',
          field: 'password_hash',
          old_value: '***',
          new_value: '***',
        },
        {
          entity: 'equipment',
          entity_id: '1',
          field: 'bios_password_enc',
          old_value: '***',
          new_value: '***',
        },
        {
          entity: 'equipment',
          entity_id: '1',
          field: 'api_key',
          old_value: '***',
          new_value: '***',
        },
      ],
      'auditDiff must mask default and extra secret fields',
    );

    const defaultOnly = auditDiff('user', 2, { password_hash: 'x' }, { password_hash: 'y' });
    expectSafeEqual(
      defaultOnly,
      [
        {
          entity: 'user',
          entity_id: '2',
          field: 'password_hash',
          old_value: '***',
          new_value: '***',
        },
      ],
      'auditDiff must mask password_hash by default',
    );
  });

  it.each([
    'user',
    'role',
    'customer',
    'branch',
    'contact',
    'customer_config',
    'equipment',
    'email_message',
    'email_review',
  ])('V-A9: never emits a version row for %s on create, update or delete', (entity) => {
    const v1 = { name: 'A', version: 1 };
    const v2 = { name: 'B', version: 2 };
    const fields = (before: typeof v1 | null, after: typeof v1 | null) =>
      auditDiff(entity, 5, before, after).map((row) => row.field);
    expect(fields(null, v1), 'create').toEqual(['name']);
    expect(fields(v1, v2), 'update').toEqual(['name']);
    expect(fields(v2, null), 'delete').toEqual(['name']);
  });

  it.each(['sla_commitment', 'email_template'])(
    'V-A9: still emits version rows for %s',
    (entity) => {
      const fields = (
        before: Record<string, unknown> | null,
        after: Record<string, unknown> | null,
      ) => auditDiff(entity, 5, before, after).map((row) => row.field);
      expect(fields(null, { version: 1 }), 'create').toEqual(['version']);
      expect(fields({ version: 1 }, { version: 2 }), 'update').toEqual(['version']);
      expect(fields({ version: 2 }, null), 'delete').toEqual(['version']);
    },
  );

  it('expects full records (omitting an existing key from after records a change to null)', () => {
    const rows = auditDiff('customer', 9, { name: 'Bank A', alias: 'BA' }, { name: 'Bank A' });
    expectSafeEqual(
      rows,
      [
        {
          entity: 'customer',
          entity_id: '9',
          field: 'alias',
          old_value: 'BA',
          new_value: null,
        },
      ],
      'auditDiff missing key in after must record change to null',
    );
  });

  it('formats Date as +07:00 ISO and objects/arrays as JSON', () => {
    const rows = auditDiff(
      'ticket',
      42,
      { at: new Date('2026-12-12T01:30:00Z'), tags: ['a'] },
      { at: new Date('2026-12-12T02:30:00Z'), tags: ['a', 'b'] },
    );

    expectSafeEqual(
      rows,
      [
        {
          entity: 'ticket',
          entity_id: '42',
          field: 'at',
          old_value: '2026-12-12T08:30:00+07:00',
          new_value: '2026-12-12T09:30:00+07:00',
        },
        {
          entity: 'ticket',
          entity_id: '42',
          field: 'tags',
          old_value: '["a"]',
          new_value: '["a","b"]',
        },
      ],
      'auditDiff must format Date as +07:00 ISO and arrays as JSON',
    );
  });

  it('preserves __proto__ own-property changes in JSON values', () => {
    const before = { filters_json: JSON.parse('{"status":{"__proto__":"A"}}') as unknown };
    const after = { filters_json: JSON.parse('{"status":{"__proto__":"B"}}') as unknown };
    const rows = auditDiff('user_preference', 1, before, after);
    expect(rows.length).toBe(1);
    expectSafeEqual(
      rows[0],
      {
        entity: 'user_preference',
        entity_id: '1',
        field: 'filters_json',
        old_value: '{"status":{"__proto__":"A"}}',
        new_value: '{"status":{"__proto__":"B"}}',
      },
      'auditDiff must preserve __proto__ own-property changes',
    );
  });

  it('handles deeply nested JSON arrays (~3200 levels) without throwing RangeError', () => {
    let deepA: unknown = 'a';
    let deepB: unknown = 'b';
    for (let i = 0; i < 3200; i += 1) {
      deepA = [deepA];
      deepB = [deepB];
    }
    const rows = auditDiff('user_preference', 2, { filters_json: deepA }, { filters_json: deepB });
    expect(rows.length).toBe(1);
    expectSafe(
      Object.is(rows[0]?.field, 'filters_json'),
      'rows[0].field must match the expected value (value withheld)',
    );
  });
});

describe('loginClientType, actorFrom and callerFrom', () => {
  it('loginClientType parses X-VPM-Client case-insensitively and trimmed, defaulting to WEB', () => {
    expect(loginClientType({ headers: { 'x-vpm-client': 'app' } })).toBe('APP');
    expect(loginClientType({ headers: { 'x-vpm-client': '  APP  ' } })).toBe('APP');
    expect(loginClientType({ headers: { 'x-vpm-client': ['App', 'web'] } })).toBe('APP');
    expect(loginClientType({ headers: { 'x-vpm-client': 'web' } })).toBe('WEB');
    expect(loginClientType({ headers: { 'x-vpm-client': 'mobile' } })).toBe('WEB');
    expect(loginClientType({ headers: {} })).toBe('WEB');
  });

  it('actorFrom and callerFrom use req.authSession.clientType, ignore X-VPM-Client headers, and reject missing session context with 401', () => {
    const webSession = {
      sessionId: 'sess-web',
      userId: 9,
      csrfToken: 'csrf',
      mustChangePassword: false,
      clientType: 'WEB' as const,
    };
    const appSession = {
      sessionId: 'sess-app',
      userId: 9,
      csrfToken: 'csrf',
      mustChangePassword: false,
      clientType: 'APP' as const,
    };

    expect(
      actorFrom({
        headers: { 'x-vpm-client': 'app' },
        user: { id: 9, sessionId: 'sess-web' },
        authSession: webSession,
      }),
    ).toEqual({
      userId: 9,
      source: 'WEB',
    });

    expect(
      actorFrom({
        headers: { 'x-vpm-client': 'web' },
        user: { id: 9, sessionId: 'sess-app' },
        authSession: appSession,
      }),
    ).toEqual({
      userId: 9,
      source: 'APP',
    });

    expectSafeEqual(
      callerFrom({
        headers: { 'x-vpm-client': 'web' },
        user: { id: 9, sessionId: 'sess-app' },
        authSession: appSession,
      }),
      {
        userId: 9,
        sessionId: 'sess-app',
        actor: { userId: 9, source: 'APP' },
      },
      'callerFrom headers user id 9 sessionId authSession appSessio must match the expected value (value withheld)',
    );

    expect(() => actorFrom({ headers: { 'x-vpm-client': 'app' }, user: { id: 9 } })).toThrow(
      expect.objectContaining({ status: 401, code: 'UNAUTHENTICATED' }),
    );
    expect(() => actorFrom({ headers: {} })).toThrow(
      expect.objectContaining({ status: 401, code: 'UNAUTHENTICATED' }),
    );
    expect(() => callerFrom({ headers: {}, user: { id: 9, sessionId: 'sess-missing' } })).toThrow(
      expect.objectContaining({ status: 401, code: 'UNAUTHENTICATED' }),
    );
  });
});

async function expectAppendOnlyError(promise: Promise<unknown>): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  const err = caught as Error & { cause?: unknown };
  const causeMsg = err.cause instanceof Error ? err.cause.message : '';
  const combined = `${err.message}\n${causeMsg}`;
  expectSafe(
    typeof combined === 'string' && /append-only/.test(combined),
    'combined must match the expected value (value withheld)',
  );
}

describe('AuditService and audit_log append-only enforcement', () => {
  let testDb: TestDb;
  const auditService = new AuditService();

  beforeAll(async () => {
    testDb = await createTestDb();
  });

  afterAll(async () => {
    await testDb.close();
  });

  it('rolls back audit_log rows when the enclosing transaction fails', async () => {
    await expect(
      testDb.db.transaction(async (tx) => {
        await auditService.write(tx, { userId: 1, source: 'WEB' }, [
          { entity: 'customer', entity_id: '10', field: 'name', old_value: null, new_value: 'A' },
          {
            entity: 'customer',
            entity_id: '10',
            field: 'level',
            old_value: null,
            new_value: 'VIP',
          },
        ]);
        const inTxRows = await tx.select().from(auditLog);
        expect(inTxRows.length).toBe(2);
        throw new Error('force rollback');
      }),
    ).rejects.toThrow('force rollback');

    const rows = await testDb.db.select().from(auditLog);
    expectSafeEqual(rows, [], 'rolled back transaction must leave no audit row');
  });

  it('writes rows on commit, masks default secret fields on write, and rejects UPDATE, DELETE and TRUNCATE as append-only', async () => {
    await testDb.db.transaction(async (tx) => {
      await auditService.write(tx, { userId: 1, source: 'SYSTEM' }, [
        { entity: 'customer', entity_id: '11', field: 'name', old_value: null, new_value: 'B' },
        {
          entity: 'user',
          entity_id: '1',
          field: 'password_hash',
          old_value: 'raw-old',
          new_value: 'raw-new',
        },
      ]);
    });

    const rows = await testDb.db.select().from(auditLog).orderBy(asc(auditLog.id));
    expect(rows.length).toBe(2);
    expectSafeEqual(
      rows[0] && {
        entity: rows[0].entity,
        entity_id: rows[0].entity_id,
        field: rows[0].field,
        old_value: rows[0].old_value,
        new_value: rows[0].new_value,
        user_id: rows[0].user_id,
        source: rows[0].source,
      },
      {
        entity: 'customer',
        entity_id: '11',
        field: 'name',
        old_value: null,
        new_value: 'B',
        user_id: 1,
        source: 'SYSTEM',
      },
      'committed audit row 0 must match expected customer name change',
    );
    expectSafeEqual(
      rows[1] && {
        entity: rows[1].entity,
        entity_id: rows[1].entity_id,
        field: rows[1].field,
        old_value: rows[1].old_value,
        new_value: rows[1].new_value,
      },
      {
        entity: 'user',
        entity_id: '1',
        field: 'password_hash',
        old_value: '***',
        new_value: '***',
      },
      'committed audit row 1 must mask password_hash',
    );

    await expectAppendOnlyError(
      testDb.owner!.db.execute(sql`UPDATE audit_log SET new_value = 'tampered'`),
    );

    await expectAppendOnlyError(testDb.owner!.db.execute(sql`DELETE FROM audit_log`));

    await expectAppendOnlyError(testDb.owner!.db.execute(sql`TRUNCATE TABLE audit_log`));
  });
});
