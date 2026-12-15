import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ScopeService, inScope } from '../../src/modules/m1-platform/core/scope.service.js';
import { assignStationsToUser, insertTestStation } from '../helpers/rbac.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import { insertTestUser } from '../helpers/test-user.js';

describe('M1 ScopeService (D37 recursive station inheritance)', () => {
  let testDb: TestDb;
  let scopeService: ScopeService;

  let hnId: number;
  let hn1Id: number;
  let hn1aId: number;
  let hcmId: number;

  beforeAll(async () => {
    testDb = await createTestDb();
    scopeService = new ScopeService(testDb.db);

    const hn = await insertTestStation(testDb.db, { name: 'HN', type: 'OPT' });
    const hn1 = await insertTestStation(testDb.db, {
      name: 'HN-1',
      type: 'BRANCH',
      parent_id: hn.id,
    });
    const hn1a = await insertTestStation(testDb.db, {
      name: 'HN-1a',
      type: 'BRANCH',
      parent_id: hn1.id,
      active: false, // inactive child station must still be inherited
    });
    const hcm = await insertTestStation(testDb.db, { name: 'HCM', type: 'OPT' });

    hnId = hn.id;
    hn1Id = hn1.id;
    hn1aId = hn1a.id;
    hcmId = hcm.id;
  });

  afterAll(async () => {
    await testDb.close();
  });

  it('inherits all descendants recursively when assigned parent station HN (including inactive child)', async () => {
    const user = await insertTestUser(testDb.db, { username: 'scope.hn' });
    await assignStationsToUser(testDb.db, user.id, [hnId]);

    const scope = await scopeService.forUser(user.id);
    expect(scope).toEqual({
      allStations: false,
      stationIds: [hnId, hn1Id, hn1aId].sort((a, b) => a - b),
      ledTeamIds: [],
    });
    expect(inScope(scope, hnId)).toBe(true);
    expect(inScope(scope, hn1Id)).toBe(true);
    expect(inScope(scope, hn1aId)).toBe(true);
    expect(inScope(scope, hcmId)).toBe(false);
  });

  it('inherits descendants when assigned intermediate station HN-1', async () => {
    const user = await insertTestUser(testDb.db, { username: 'scope.hn1' });
    await assignStationsToUser(testDb.db, user.id, [hn1Id]);

    const scope = await scopeService.forUser(user.id);
    expect(scope).toEqual({
      allStations: false,
      stationIds: [hn1Id, hn1aId].sort((a, b) => a - b),
      ledTeamIds: [],
    });
    expect(inScope(scope, hnId)).toBe(false);
    expect(inScope(scope, hn1Id)).toBe(true);
    expect(inScope(scope, hn1aId)).toBe(true);
    expect(inScope(scope, hcmId)).toBe(false);
  });

  it('combines multiple assigned branches (HN-1a and HCM) sorted ascending without duplicates', async () => {
    const user = await insertTestUser(testDb.db, { username: 'scope.multi' });
    await assignStationsToUser(testDb.db, user.id, [hcmId, hn1aId]);

    const scope = await scopeService.forUser(user.id);
    expect(scope).toEqual({
      allStations: false,
      stationIds: [hn1aId, hcmId].sort((a, b) => a - b),
      ledTeamIds: [],
    });
  });

  it('deduplicates when user is assigned both parent and child stations', async () => {
    const user = await insertTestUser(testDb.db, { username: 'scope.overlap' });
    await assignStationsToUser(testDb.db, user.id, [hnId, hn1Id, hn1aId]);

    const scope = await scopeService.forUser(user.id);
    expect(scope.stationIds).toEqual([hnId, hn1Id, hn1aId].sort((a, b) => a - b));
  });

  it('returns allStations: true and inScope true for any station when all_stations is enabled', async () => {
    const user = await insertTestUser(testDb.db, {
      username: 'scope.all',
      all_stations: true,
    });

    const scope = await scopeService.forUser(user.id);
    expect(scope).toEqual({
      allStations: true,
      stationIds: [],
      ledTeamIds: [],
    });
    expect(inScope(scope, hnId)).toBe(true);
    expect(inScope(scope, hcmId)).toBe(true);
    expect(inScope(scope, 999_999)).toBe(true);
  });

  it('returns empty stationIds and inScope false when user has no stations', async () => {
    const user = await insertTestUser(testDb.db, { username: 'scope.none' });

    const scope = await scopeService.forUser(user.id);
    expect(scope).toEqual({
      allStations: false,
      stationIds: [],
      ledTeamIds: [],
    });
    expect(inScope(scope, hnId)).toBe(false);
  });
});
