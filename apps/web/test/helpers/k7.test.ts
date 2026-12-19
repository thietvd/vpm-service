import { QueryClient } from '@tanstack/react-query';
import { it } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { auditKeys } from '../../src/queries/audit';
import { equipmentKeys } from '../../src/queries/equipment';
import { orgKeys } from '../../src/queries/org';
import { slaKeys } from '../../src/queries/sla';
import { expectK7Invalidated, expectK7Untouched, seedK7Cache } from './k7';
import { expectSafeThrow } from './safe-expect';

it('gieo đủ tám khóa riêng biệt và kiểm trạng thái trước, sau khi làm mới', async () => {
  const client = new QueryClient();
  const userId = 42;
  const keys = seedK7Cache(client, userId);
  expectSafe(keys.length === 8 && client.getQueryCache().getAll().length === 8, 'Thiếu khóa K7');
  expectK7Untouched(client, keys, 'Cache ban đầu phải còn hiệu lực');

  const page = { page: 1, page_size: 50 };
  for (const queryKey of [
    orgKeys.listStations(userId),
    orgKeys.listCandidates(userId, { station_id: 10 }),
    orgKeys.listUsers(userId, page),
    equipmentKeys.listEquipment(userId, page),
    slaKeys.listSlaLevels(userId),
    auditKeys.listAudit(userId, page),
  ]) {
    await client.invalidateQueries({ queryKey, exact: true });
  }
  await client.invalidateQueries({ queryKey: ['org', 'getUser'] });
  await client.invalidateQueries({ queryKey: ['teams'] });
  expectK7Invalidated(client, keys, 'Phải làm mới đủ tám khóa đọc K7');
});

it('phát hiện bỏ sót một tiền tố và từ chối cache chỉ làm mới một phần', async () => {
  const client = new QueryClient();
  const keys = seedK7Cache(client, 42);
  await client.invalidateQueries({ predicate: (query) => query.queryKey[0] !== 'sla' });
  expectSafeThrow(
    () => expectK7Invalidated(client, keys, 'Thiếu tiền tố'),
    /^Thiếu tiền tố$/,
    'Phải phát hiện bỏ sót SLA',
  );
  expectSafeThrow(
    () => expectK7Untouched(client, keys, 'Đã thay đổi'),
    /^Đã thay đổi$/,
    'Phải phát hiện cache đã thay đổi',
  );
});

it('cả hai phép kiểm đều từ chối khóa vắng mặt và chỉ báo câu cố định', () => {
  const client = new QueryClient();
  const missing = [['SENTINEL-9f3a']];
  for (const check of [expectK7Untouched, expectK7Invalidated]) {
    expectSafeThrow(
      () => check(client, missing, 'Thiếu khóa'),
      /^Thiếu khóa$/,
      'Không được bỏ qua khóa vắng mặt hoặc in khóa',
    );
  }
});
