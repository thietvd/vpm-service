import type { Server } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import type { BranchDto, ContactDto, CustomerConfigDto, CustomerDto, Page } from '@vpm/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { Db } from '../../src/db/client.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import {
  checkConcurrentPuts,
  checkUnchangedPut,
  checkVersionLifecycle,
  checkVersionNotAudited,
  configVersionOf,
  errorOf,
  errorWithoutDetails,
  expectCreatedAtVersionOne,
  sendJson,
  staleVersion,
  versionOf,
  type ApiResult,
  type ApiSession,
  type VersionedCase,
  type VersionedRecord,
} from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { getMaxAuditId, loginFresh } from '../helpers/writer-verification.js';

const customerBody = (variant: number) => ({
  name: `Version Bank ${variant}`,
  register_address: '1 Test Street',
});
const branchBody = (variant: number) => ({ name: `Version Branch ${variant}`, type: 'ONSITE' });
const contactBody = (variant: number) => ({
  name: `Version Contact ${variant}`,
  gender: 'MALE',
  mobile_phone: '0900000153',
});
const configBody = (variant: number) => ({
  bank_notify_config: {
    to: [],
    cc: [],
    events: {
      NEW: false,
      ASSIGN: false,
      PAUSE: false,
      ARRIVED: false,
      SOLVING: false,
      SOLVED: false,
      APPROVAL: false,
    },
  },
  d10_review_rules: [{ match: 'contains', pattern: `variant ${variant}` }],
});

describe('Record versions of customers and their data (#153, e2e)', { timeout: 30_000 }, () => {
  let testApp: TestApp;
  let server: Server;
  let db: Db;
  let admin: LoggedInTestUser;

  const put = (
    path: string,
    body: Record<string, unknown>,
    session: ApiSession = admin,
  ): Promise<ApiResult> => sendJson(server, session, 'put', path, body);

  async function createdBody<T extends { version: number }>(
    path: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    const res = await sendJson(server, admin, 'post', path, body);
    expect(res.status).toBe(201);
    const created = res.body as T;
    expectCreatedAtVersionOne(created);
    return created;
  }
  const createCustomer = () => createdBody<CustomerDto>('/customers', customerBody(0));

  /** Reads list endpoints that return either a page or a plain array. */
  async function readListed(path: string, id: number): Promise<{ id: number; version: number }[]> {
    const { body } = await sendJson(server, admin, 'get', path);
    const items = Array.isArray(body)
      ? (body as { id: number; version: number }[])
      : (body as Page<{ id: number; version: number }>).items;
    const found = items.filter((item) => item.id === id);
    expect(found).toHaveLength(1);
    return found;
  }

  const CASES: VersionedCase[] = [
    {
      name: 'customer',
      entity: 'customer',
      field: 'name',
      body: customerBody,
      create: async (): Promise<VersionedRecord> => {
        const { id } = await createCustomer();
        const path = `/customers/${id}`;
        return {
          entityId: id,
          path,
          read: async () => {
            const detail = await sendJson(server, admin, 'get', path);
            const listed = await readListed('/customers?page_size=200', id);
            return [...listed, detail.body as CustomerDto].map((dto) => ({ ...dto }));
          },
        };
      },
    },
    {
      name: 'branch',
      entity: 'branch',
      field: 'name',
      body: branchBody,
      create: async (): Promise<VersionedRecord> => {
        const customer = await createCustomer();
        const listPath = `/customers/${customer.id}/branches`;
        const { id } = await createdBody<BranchDto>(listPath, branchBody(0));
        return {
          entityId: id,
          path: `${listPath}/${id}`,
          read: async () => (await readListed(listPath, id)).map((dto) => ({ ...dto })),
        };
      },
    },
    {
      name: 'contact',
      entity: 'contact',
      field: 'name',
      body: contactBody,
      create: async (): Promise<VersionedRecord> => {
        const customer = await createCustomer();
        const listPath = `/customers/${customer.id}/contacts`;
        const { id } = await createdBody<ContactDto>(listPath, contactBody(0));
        return {
          entityId: id,
          path: `${listPath}/${id}`,
          read: async () => (await readListed(listPath, id)).map((dto) => ({ ...dto })),
        };
      },
    },
    {
      name: 'customer config',
      entity: 'customer_config',
      field: 'd10_review_rules',
      body: configBody,
      create: async (): Promise<VersionedRecord> => {
        const { id } = await createCustomer();
        const path = `/customers/${id}/config`;
        const first = await put(path, { ...configBody(0), base_version: null });
        expect(first.status).toBe(200);
        return {
          entityId: id,
          path,
          read: async () => {
            const detail = await sendJson(server, admin, 'get', path);
            return [{ ...(detail.body as CustomerConfigDto & { version: number }) }];
          },
        };
      },
    },
  ];

  const context = () => ({ db, server, caller: admin });
  const twoSessions = async () =>
    [
      await loginFresh(db, server, admin.username, admin.password),
      await loginFresh(db, server, admin.username, admin.password),
    ] as const;

  beforeAll(async () => {
    testApp = await createTestApp();
    server = testApp.app.getHttpServer();
    db = testApp.db;
    admin = await createAndLoginUser(db, server, {
      username: 'ver.m2.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
  }, 60_000);

  afterAll(async () => {
    await testApp.close();
  });

  it.each(CASES)('V-A1: $name starts at 1, bumps to 2, rejects a second edit from 1', (c) =>
    checkVersionLifecycle(context(), c),
  );

  it('V-A1: editing a branch, a contact or the config does not bump the customer', async () => {
    const customer = await createCustomer();
    const base = `/customers/${customer.id}`;
    const branch = await createdBody<BranchDto>(`${base}/branches`, branchBody(0));
    const contact = await createdBody<ContactDto>(`${base}/contacts`, contactBody(0));
    for (const res of [
      await put(`${base}/branches/${branch.id}`, { ...branchBody(1), base_version: 1 }),
      await put(`${base}/contacts/${contact.id}`, { ...contactBody(1), base_version: 1 }),
      await put(`${base}/config`, { ...configBody(1), base_version: null }),
    ]) {
      expect(res.status).toBe(200);
    }
    expect(await versionOf(db, 'customer', customer.id)).toBe(1);
  });

  it.each(CASES)('V-A2: unchanged PUT of $name keeps the version, a stale one is 409', (c) =>
    checkUnchangedPut(context(), c),
  );

  it('V-A2: coordinates that round to the stored value leave the branch unchanged', async () => {
    const customer = await createCustomer();
    const listPath = `/customers/${customer.id}/branches`;
    const at = (latitude: number | null, longitude: number | null) => ({
      ...branchBody(0),
      latitude,
      longitude,
    });
    const isAt = (dto: BranchDto, latitude: number | null, longitude: number | null) =>
      dto.latitude === latitude && dto.longitude === longitude;

    const branch = await createdBody<BranchDto>(listPath, at(10.123456, 106.654321));
    const path = `${listPath}/${branch.id}`;
    const auditBefore = await getMaxAuditId(db);
    const same = await put(path, { ...at(10.1234561, 106.6543214), base_version: 1 });
    expect(same.status).toBe(200);
    expect((same.body as BranchDto).version).toBe(1);
    expect(await getMaxAuditId(db)).toBe(auditBefore);

    // Halfway between two stored values: PostgreSQL rounds away from zero, on POST and on PUT.
    for (const [sent, stored] of [
      [at(10.1234565, -106.6543215), [10.123457, -106.654322]],
      [at(-10.1234565, 106.6543215), [-10.123457, 106.654322]],
      [at(0.0000005, -0.0000005), [0.000001, -0.000001]],
    ] as const) {
      const half = await createdBody<BranchDto>(listPath, sent);
      expectSafe(isAt(half, stored[0], stored[1]), 'POST must round halves like PostgreSQL');
      const halfAudit = await getMaxAuditId(db);
      const again = await put(`${listPath}/${half.id}`, { ...sent, base_version: 1 });
      expect(again.status).toBe(200);
      expect((again.body as BranchDto).version).toBe(1);
      expect(await getMaxAuditId(db)).toBe(halfAudit);
    }
    const moved = await put(path, { ...at(10.1234565, -106.6543215), base_version: 1 });
    expect(moved.status).toBe(200);
    expect((moved.body as BranchDto).version).toBe(2);
    expectSafe(
      isAt(moved.body as BranchDto, 10.123457, -106.654322),
      'PUT must round halves like PostgreSQL',
    );

    const rounded = await createdBody<BranchDto>(listPath, at(10.12345678, 106.65432149));
    expectSafe(isAt(rounded, 10.123457, 106.654321), 'POST must store six decimals');

    const zero = await createdBody<BranchDto>(listPath, at(0, null));
    const zeroSame = await put(`${listPath}/${zero.id}`, { ...at(0, null), base_version: 1 });
    expect(zeroSame.status).toBe(200);
    expect((zeroSame.body as BranchDto).version).toBe(1);
    expectSafe(isAt(zeroSame.body as BranchDto, 0, null), 'Zero and null must be kept');
    const toNull = await put(`${listPath}/${zero.id}`, { ...at(null, 0), base_version: 1 });
    expect(toNull.status).toBe(200);
    expect((toNull.body as BranchDto).version).toBe(2);
    expectSafe(isAt(toNull.body as BranchDto, null, 0), 'Zero and null must stay different');
  });

  it.each(CASES)(
    'V-A7: concurrent PUTs of $name from one version give one 200, one 409',
    async (c) => checkConcurrentPuts(context(), c, await twoSessions()),
  );

  it('V-A7: two concurrent first saves of a config give one 200, one 409 at version 1', async () => {
    const { id } = await createCustomer();
    const path = `/customers/${id}/config`;
    const sessions = await twoSessions();
    const bodies = [configBody(1), configBody(2)] as const;
    const results = await Promise.all(
      bodies.map((body, i) => put(path, { ...body, base_version: null }, sessions[i])),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results.findIndex((r) => r.status === 200);
    expect(errorOf(results[1 - winner]!)).toEqual(staleVersion(1));

    const stored = (await sendJson(server, admin, 'get', path)).body as CustomerConfigDto;
    expect(stored.version).toBe(1);
    expectSafe(
      isDeepStrictEqual(stored.d10_review_rules, bodies[winner]!.d10_review_rules),
      'The stored config must be the one sent by the winner',
    );
  });

  it.each(CASES)('V-A9: creating and editing $name never audits version', (c) =>
    checkVersionNotAudited(context(), c),
  );

  it('V-A8: an unsaved config has version null and only accepts base_version null', async () => {
    const { id } = await createCustomer();
    const path = `/customers/${id}/config`;
    const read = async () => {
      const { body } = await sendJson(server, admin, 'get', path);
      const { version, is_default } = body as CustomerConfigDto;
      return { version, is_default };
    };
    expect(await read()).toEqual({ version: null, is_default: true });

    const auditBefore = await getMaxAuditId(db);
    const early = await put(path, { ...configBody(1), base_version: 1 });
    expect(errorOf(early)).toEqual(staleVersion(null));
    expect(await configVersionOf(db, id)).toBeNull();
    expect(await getMaxAuditId(db)).toBe(auditBefore);

    const first = await put(path, { ...configBody(1), base_version: null });
    expect(first.status).toBe(200);
    expect((first.body as CustomerConfigDto).version).toBe(1);
    expect(await read()).toEqual({ version: 1, is_default: false });

    const again = await put(path, { ...configBody(2), base_version: null });
    expect(errorOf(again)).toEqual(staleVersion(1));
    expect(await configVersionOf(db, id)).toBe(1);
  });

  describe('V-A6: order of checks with a stale version', () => {
    const STALE = 99;
    let customer: CustomerDto;
    let other: CustomerDto;
    let branch: BranchDto;
    let contact: ContactDto;

    beforeAll(async () => {
      customer = await createCustomer();
      other = await createCustomer();
      branch = await createdBody<BranchDto>(`/customers/${customer.id}/branches`, branchBody(0));
      contact = await createdBody<ContactDto>(`/customers/${customer.id}/contacts`, contactBody(0));
    });

    const putAll = (
      customerId: number,
      branchId: number,
      contactId: number,
      session: ApiSession = admin,
    ): Promise<ApiResult[]> => {
      const base = `/customers/${customerId}`;
      return Promise.all([
        put(base, { ...customerBody(1), base_version: STALE }, session),
        put(`${base}/branches/${branchId}`, { ...branchBody(1), base_version: STALE }, session),
        put(`${base}/contacts/${contactId}`, { ...contactBody(1), base_version: STALE }, session),
        put(`${base}/config`, { ...configBody(1), base_version: STALE }, session),
      ]);
    };

    it('V-A6: missing permission is 403', async () => {
      const station = await insertTestStation(db, { name: 'HN' });
      const eng = await createAndLoginUser(db, server, {
        username: 'ver.m2.eng',
        roleCodes: ['ENG'],
        stationIds: [station.id],
      });
      for (const res of await putAll(customer.id, branch.id, contact.id, eng)) {
        expect(errorOf(res)).toEqual(errorWithoutDetails(403, 'FORBIDDEN'));
      }
    });

    it('V-A6: unknown ids are 404 without current_version', async () => {
      for (const res of await putAll(999999, 999999, 999999)) {
        expect(errorOf(res)).toEqual(errorWithoutDetails(404, 'NOT_FOUND'));
      }
    });

    it('V-A6: a branch or contact of another customer is 404 without current_version', async () => {
      const base = `/customers/${other.id}`;
      for (const res of [
        await put(`${base}/branches/${branch.id}`, { ...branchBody(1), base_version: STALE }),
        await put(`${base}/contacts/${contact.id}`, { ...contactBody(1), base_version: STALE }),
      ]) {
        expect(errorOf(res)).toEqual(errorWithoutDetails(404, 'NOT_FOUND'));
      }
    });
  });
});
