import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acquireSharedAdvisoryXactLock,
  acquireAdvisoryXactLock,
  ADVISORY_LOCKS,
} from '../../src/db/pg-utils.js';
import { stations } from '../../src/modules/m1-platform/schema.js';
import { waitForRefusedTryLock } from '../helpers/advisory-race.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { sendJson } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  capturePerTxSql,
  getBackendPid,
  HAS_POSTGRES,
  waitForBlockedByPid,
} from '../helpers/writer-verification.js';

const TREE = ADVISORY_LOCKS.M1_STATION_TREE;
const LOCK_TIMEOUT_MS = 1_500;

describe('The lock of the station tree (#250)', { timeout: 30_000 }, () => {
  let testApp: TestApp;
  let admin: LoggedInTestUser;
  let parentA: number;
  let parentB: number;
  let child: number;
  let serial = 0;

  beforeAll(async () => {
    testApp = await createTestApp({ env: { ADMIN_LOCK_TIMEOUT_MS: String(LOCK_TIMEOUT_MS) } });
    admin = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'tree.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    parentA = (await insertTestStation(testApp.db, { name: 'Tree A' })).id;
    parentB = (await insertTestStation(testApp.db, { name: 'Tree B' })).id;
  });

  beforeEach(async () => {
    serial += 1;
    const name = `Tree child ${serial}`;
    child = (await insertTestStation(testApp.db, { name, parent_id: parentA })).id;
  });

  afterAll(() => testApp.close());

  const send = (method: 'post' | 'put', path: string, body: Record<string, unknown>) =>
    sendJson(testApp.app.getHttpServer(), admin, method, path, body);
  const body = (values: Record<string, unknown>) => ({
    name: `Tree child ${serial}`,
    type: 'OPT',
    province: null,
    city: null,
    active: true,
    parent_id: parentA,
    ...values,
  });
  const parentOf = async (id: number) =>
    (await testApp.db.select().from(stations).where(eq(stations.id, id)))[0]?.parent_id;

  it.each([
    ['a new station', true, () => send('post', '/stations', body({ name: `New ${serial}` }))],
    ['another parent', true, () => send('put', `/stations/${child}`, body({ parent_id: parentB }))],
    ['only a new name', false, () => send('put', `/stations/${child}`, body({ name: 'Renamed' }))],
  ])('%s: takes the lock before the write: %s', async (_name, isLocked, run) => {
    let status = 0;
    const traces = await capturePerTxSql(testApp.db, async () => {
      ({ status } = await run());
    });
    expect(Math.floor(status / 100)).toBe(2);
    const steps = traces
      .flatMap(({ queries }) => queries)
      .flatMap((text) => {
        if (/pg_try_advisory_xact_lock\(/i.test(text)) return ['lock'];
        return /^(?:insert into|update) "station"/i.test(text) ? ['write'] : [];
      });
    expect(steps).toEqual(isLocked ? ['lock', 'write'] : ['write']);
  });

  // PGlite has one connection, so only the api-postgres job can prove who waits for whom.
  describe.skipIf(!HAS_POSTGRES)('PostgreSQL', () => {
    /** Runs `run` while another transaction holds the tree shared, as a long import does. */
    const whileShared = async <T>(run: (release: () => void) => Promise<T>): Promise<T> => {
      const held = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      const holder = testApp.db.transaction(async (tx) => {
        await acquireSharedAdvisoryXactLock(tx, TREE);
        held.resolve();
        await released.promise;
      });
      try {
        await held.promise;
        return await run(released.resolve);
      } finally {
        released.resolve();
        await holder;
      }
    };
    const createCustomer = async (name: string) => {
      const start = performance.now();
      const { status } = await send('post', '/customers', { name });
      return { status, ms: performance.now() - start };
    };

    it('another parent waits for a writer, and does not stop the other writers', async () => {
      const alone = await createCustomer('Tree Bank 0');
      let isMoved = false;
      const { moving, during } = await whileShared(async (release) => {
        const moving: ReturnType<typeof send>[] = [];
        const outcome = await waitForRefusedTryLock(
          () => {
            const move = send('put', `/stations/${child}`, body({ parent_id: parentB }));
            moving.push(
              move.finally(() => {
                isMoved = true;
              }),
            );
          },
          () => isMoved,
        );
        expect(outcome).toBe('refused');
        const during = [];
        for (let i = 1; i <= 5; i += 1) {
          during.push(await createCustomer(`Tree Bank ${i}`));
        }
        expect([isMoved, await parentOf(child)]).toEqual([false, parentA]);
        release();
        return { moving, during };
      });
      expect([(await moving[0]!).status, await parentOf(child)]).toEqual([200, parentB]);
      expect([alone, ...during].map(({ status }) => status)).toEqual(Array(6).fill(201));
      const slowest = Math.max(...during.map(({ ms }) => ms));
      console.info(
        `[#250] one write: ${alone.ms.toFixed(1)} ms alone, at most ${slowest.toFixed(1)} ms behind a waiting change of the tree`,
      );
      expect(slowest).toBeLessThan(LOCK_TIMEOUT_MS / 2);
    });

    it('another parent is refused when a writer holds the tree for too long', async () => {
      const res = await whileShared(() =>
        send('put', `/stations/${child}`, body({ parent_id: parentB })),
      );
      const { code, details } = res.body as { code?: string; details?: { reason?: string } };
      expect([res.status, code, details?.reason]).toEqual([429, 'RATE_LIMITED', 'LOCK_TIMEOUT']);
      expect(await parentOf(child)).toBe(parentA);
    });

    it('a writer waits for a change of the tree that is not committed', async () => {
      let isDone = false;
      const writes: ReturnType<typeof createCustomer>[] = [];
      const hasWaited = await testApp.db.transaction(async (tx) => {
        await acquireAdvisoryXactLock(tx, TREE);
        const pid = await getBackendPid(tx);
        writes.push(
          createCustomer('Tree Bank waiting').finally(() => {
            isDone = true;
          }),
        );
        return (await waitForBlockedByPid(testApp.db, pid, () => isDone)) !== null;
      });
      expect([hasWaited, (await writes[0]!).status]).toEqual([true, 201]);
    });

    it('the shared lock costs one short query', async () => {
      const rounds = 200;
      const ms = await testApp.db.transaction(async (tx) => {
        const start = performance.now();
        for (let i = 0; i < rounds; i += 1) {
          await acquireSharedAdvisoryXactLock(tx, TREE);
        }
        return (performance.now() - start) / rounds;
      });
      console.info(`[#250] shared lock: ${ms.toFixed(2)} ms`);
      expect(ms).toBeLessThan(20);
    });
  });
});
