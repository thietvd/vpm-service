import { useQuery } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { ApiRequestError } from '@vpm/api-client';
import { describe, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { apiError, settle, setupCustomerTests } from '../../../test/helpers/customers';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { createFakeSession } from '../../../test/helpers/session';
import { useScopedWrite } from '../../queries/scoped-write';
import { isContactsConflict } from '../equipment/equipment-form';
import { useFieldErrors, type UseFieldErrorsOptions } from './useFieldErrors';
import { useRecordModal } from './useRecordModal';

const SOURCE_KEY = ['nguon', 1];
const OTHER_KEY = ['nguon', 2];

/** Mở hộp sửa rồi gửi một lệnh ghi nhận đúng lỗi này. Bản ghi không có `name`. */
async function submitAndFail(error: ApiRequestError, isConflict?: (error: unknown) => boolean) {
  const read = vi.fn(() => Promise.resolve({ id: 101 }));
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(OTHER_KEY, { id: 102 });
  const hook = renderHook(
    () => {
      const query = useQuery({ queryKey: SOURCE_KEY, queryFn: read });
      const { deps, scopeGenAtRender } = useScopedWrite();
      return useRecordModal<{ id: number }>({
        queryKey: SOURCE_KEY,
        query,
        isDenied: false,
        write: {
          deps,
          scopeGenAtRender,
          syncState: { phase: 'idle' },
          acknowledgeReload: () => {},
        },
        ...(isConflict ? { isConflict } : {}),
      });
    },
    { wrapper: createFakeSession().createWrapper(queryClient) },
  );
  await waitForSafe(() => !hook.result.current.isLocked, 'Nguồn phải tải xong');
  act(() => hook.result.current.open({ kind: 'edit', base: { id: 101 } }));
  const openSeq = hook.result.current.modal?.openSeq ?? -1;
  await act(() =>
    hook.result.current.submit({ openSeq, targetId: 101 }, () =>
      Promise.resolve({ status: 'error', error }),
    ),
  );
  await settle();
  expectSafe(hook.result.current.modal?.openSeq === openSeq, 'Hộp phải còn mở');
  expectSafe(
    queryClient.getQueryState(OTHER_KEY)?.isInvalidated === false,
    'Không được đụng khóa khác',
  );
  return { state: hook.result.current, reads: read.mock.calls.length };
}

describe('useRecordModal', () => {
  setupCustomerTests();

  it('13-R1: có isConflict nhận CONTACT_NOT_OF_CUSTOMER thì là xung đột, không phải lỗi gửi, đọc lại nguồn', async () => {
    const { state, reads } = await submitAndFail(
      apiError(422, 'CONTACT_NOT_OF_CUSTOMER'),
      isContactsConflict,
    );
    expectSafe(state.hasConflict, 'Phải vào trạng thái xung đột');
    expectSafe(state.submitError === null, 'Không được báo thành lỗi gửi');
    expectSafe(reads === 2, 'Phải đọc lại nguồn đúng một lần');
  });

  it('13-R1: có isConflict thì STALE_VERSION vẫn là xung đột, 409 khác vẫn là lỗi gửi', async () => {
    const stale = await submitAndFail(apiError(409, 'STALE_VERSION'), isContactsConflict);
    expectSafe(
      stale.state.hasConflict && stale.state.submitError === null && stale.reads === 2,
      'Lệch bản gốc phải là xung đột',
    );
    const conflict = apiError(409, 'CONFLICT');
    const other = await submitAndFail(conflict, isContactsConflict);
    expectSafe(
      !other.state.hasConflict && other.state.submitError === conflict && other.reads === 1,
      'Lỗi 409 khác phải là lỗi gửi',
    );
  });

  it('13-R1 [Hồi quy]: không truyền isConflict thì CONTACT_NOT_OF_CUSTOMER là lỗi gửi, không đọc lại', async () => {
    const error = apiError(422, 'CONTACT_NOT_OF_CUSTOMER');
    const { state, reads } = await submitAndFail(error);
    expectSafe(!state.hasConflict, 'Không được vào trạng thái xung đột');
    expectSafe(state.submitError === error, 'Phải là lỗi gửi');
    expectSafe(reads === 1, 'Không được đọc lại nguồn');
  });

  it('13-R1 [Hồi quy]: không truyền isConflict thì STALE_VERSION vẫn là xung đột', async () => {
    const { state, reads } = await submitAndFail(apiError(409, 'STALE_VERSION'));
    expectSafe(
      state.hasConflict && state.submitError === null && reads === 2,
      'Lệch bản gốc phải là xung đột',
    );
  });
});

describe('useFieldErrors: tham số tùy chọn', () => {
  setupCustomerTests();

  const FIELDS = ['name', 'level'] as const;
  const errorsOf = (error: unknown, options?: UseFieldErrorsOptions) =>
    renderHook(() => useFieldErrors(FIELDS, error, options), {
      wrapper: createFakeSession().createWrapper(createTestQueryClient()),
    }).result.current;

  it('codeToField đưa lỗi không có field về đúng ô, không truyền thì là lỗi chung', () => {
    const error = apiError(422, 'SLA_LEVEL_INVALID');
    const mapped = errorsOf(error, { codeToField: { SLA_LEVEL_INVALID: 'level' } });
    expectSafe(mapped.errorOf('level') !== null, 'Lỗi phải nằm ở ô đã nêu');
    expectSafe(
      mapped.general === null && mapped.errorOf('name') === null,
      'Không được thêm lỗi chung hay lỗi ô khác',
    );
    const plain = errorsOf(error);
    expectSafe(
      plain.general !== null && plain.errorOf('level') === null,
      'Không truyền thì phải như cũ',
    );
  });

  it('textByCode thay chữ của ô đã có lỗi, chỉ với đúng mã đó', () => {
    const options = { textByCode: { CONFLICT: 'customers:errors.required' } };
    const text = 'Vui lòng nhập trường này.';
    const onField = errorsOf(apiError(409, 'CONFLICT', { field: 'name' }), options);
    expectSafe(onField.errorOf('name') === text, 'Ô có lỗi phải hiện câu riêng');
    expectSafe(
      onField.errorOf('level') === null && onField.general === null,
      'Không được thêm lỗi chỗ khác',
    );
    const otherCode = errorsOf(
      apiError(422, 'CATALOG_CODE_INACTIVE', { field: 'name' }),
      options,
    ).errorOf('name');
    expectSafe(otherCode !== null && otherCode !== text, 'Mã khác phải giữ câu mặc định');
  });

  it('textByCode không đổi lỗi chung', () => {
    const error = apiError(409, 'CONFLICT');
    const changed = errorsOf(error, { textByCode: { CONFLICT: 'customers:errors.required' } });
    expectSafe(
      changed.general !== null && changed.general === errorsOf(error).general,
      'Lỗi chung phải giữ câu mặc định',
    );
  });
});
