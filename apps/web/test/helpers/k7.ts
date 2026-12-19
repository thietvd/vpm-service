// Chỉ dùng trong Vitest. Truyền câu cố định, không kèm khóa hay dữ liệu cache.
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { auditKeys } from '../../src/queries/audit';
import { equipmentKeys } from '../../src/queries/equipment';
import { orgKeys } from '../../src/queries/org';
import { slaKeys } from '../../src/queries/sla';

// getUser và teams chưa có hook đọc. Chuyển từng builder về queries/ khi có hook.
const getUserKey = (userId: number, id: number) => ['org', 'getUser', userId, id] as const;
const listTeamsKey = (userId: number) => ['teams', 'listTeams', userId, null] as const;

export function seedK7Cache(queryClient: QueryClient, userId: number): readonly QueryKey[] {
  const page = { page: 1, page_size: 50 };
  const keys = [
    orgKeys.listStations(userId),
    orgKeys.listCandidates(userId, { station_id: 10 }),
    orgKeys.listUsers(userId, page),
    getUserKey(userId, 7),
    listTeamsKey(userId),
    equipmentKeys.listEquipment(userId, page),
    slaKeys.listSlaLevels(userId),
    auditKeys.listAudit(userId, page),
  ];
  for (const key of keys) queryClient.setQueryData(key, { seeded: true });
  return keys;
}

function expectK7State(
  queryClient: QueryClient,
  keys: readonly QueryKey[],
  invalidated: boolean,
  fixedMessage: string,
): void {
  for (const key of keys) {
    if (queryClient.getQueryState(key)?.isInvalidated !== invalidated) {
      throw new Error(fixedMessage);
    }
  }
}

export function expectK7Invalidated(
  queryClient: QueryClient,
  keys: readonly QueryKey[],
  fixedMessage: string,
): void {
  expectK7State(queryClient, keys, true, fixedMessage);
}

export function expectK7Untouched(
  queryClient: QueryClient,
  keys: readonly QueryKey[],
  fixedMessage: string,
): void {
  expectK7State(queryClient, keys, false, fixedMessage);
}
