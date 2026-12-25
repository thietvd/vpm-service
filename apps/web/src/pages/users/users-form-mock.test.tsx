import { updateUser } from '@vpm/api-client';
import type { UpdateUserInput, UserDto } from '@vpm/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { makeUser, mockApi, SIGNER, USER_A } from '../../../test/helpers/users-form';
import { http } from '../../api/http';
import { buildUpdateInput, draftFromUser } from './user-form';

/** Gửi qua client thật: body có khóa team_id, branch_ids mang giá trị undefined. */
async function save(user: UserDto, patch: Partial<UpdateUserInput> = {}) {
  const { store } = mockApi([user]);
  const input = { ...buildUpdateInput(draftFromUser(user), user), ...patch };
  const response = await updateUser(http, user.id, input);
  return { response, stored: store.get(user.id)! };
}

const same = (a: UserDto, b: UserDto) => JSON.stringify(a) === JSON.stringify(b);

describe('Máy chủ giả của hộp Người dùng: PUT như máy chủ thật', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const USERS = [
    ['nội bộ có nhóm', USER_A],
    ['người ký có chi nhánh', SIGNER],
  ] as const;

  it.each(USERS)('%s: PUT nguyên trạng giữ quan hệ và phiên bản', async (_label, user) => {
    const { response, stored } = await save(user);
    expect(stored.version).toBe(user.version);
    expectSafe(same(stored, user) && same(response, user), 'Bản lưu phải giữ nguyên');
  });

  it.each(USERS)('%s: PUT chỉ đổi tên giữ quan hệ, tăng đúng một', async (_label, user) => {
    const { response, stored } = await save(user, { full_name: 'Tên Khác' });
    const wanted = { ...user, full_name: 'Tên Khác', version: user.version + 1 };
    expect(stored.version).toBe(wanted.version);
    expectSafe(same(stored, wanted) && same(response, wanted), 'Chỉ được đổi tên');
  });

  it('PUT có phần tử trùng và khác thứ tự không phải là thay đổi', async () => {
    const internal = makeUser({ station_ids: [9, 10] });
    const saved = await save(internal, {
      role_codes: ['TEAM_LEAD', 'ENG', 'ENG'],
      station_ids: [10, 9, 10],
    });
    expect(saved.stored.version).toBe(internal.version);
    expectSafe(same(saved.stored, internal), 'Bản lưu của người nội bộ phải giữ nguyên');

    const signer = await save(SIGNER, { branch_ids: [12, 11, 12] });
    expect(signer.stored.version).toBe(SIGNER.version);
    expectSafe(same(signer.stored, SIGNER), 'Bản lưu của người ký phải giữ nguyên');
  });

  it('PUT đổi tập và có phần tử trùng: lưu tập đã bỏ trùng, tăng đúng một', async () => {
    const { stored } = await save(USER_A, { station_ids: [11, 10, 11] });
    expect(stored.version).toBe(USER_A.version + 1);
    expect(stored.station_ids).toEqual([10, 11]);
  });
});
