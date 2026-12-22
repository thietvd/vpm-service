import { ApiRequestError } from '@vpm/api-client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import {
  bodyHas,
  check,
  chooseCustomer,
  dialog,
  errorTextOf,
  field,
  fillInternal,
  ID_CANARY,
  mockApi,
  noDialog,
  NOT_HANDLED,
  openCreate,
  openEditReady,
  RAW_CANARY,
  renderTab,
  saveButton,
  setupUserForm,
  SIGNER,
  type,
  USER_A,
  USER_B,
} from '../../../test/helpers/users-form';
import i18n from '../../i18n';

describe('AD-01 UserFormModal', () => {
  setupUserForm();

  it('08-5.1: chọn ADMIN thì ô tất cả trạm bật và khóa, bỏ ADMIN thì trở lại, POST gửi true', async () => {
    const { writes } = mockApi();
    renderTab();
    await fillInternal();
    expect(check('Tất cả trạm').checked).toBe(false);
    fireEvent.click(check('Vai Quản Trị'));
    expect(check('Tất cả trạm').checked).toBe(true);
    expect(check('Tất cả trạm').disabled).toBe(true);
    fireEvent.click(check('Vai Quản Trị'));
    expect(check('Tất cả trạm').checked).toBe(false);
    expect(check('Tất cả trạm').disabled).toBe(false);
    fireEvent.click(check('Vai Quản Trị'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
    expectSafe(
      writes()[0]!.body['all_stations'] === true &&
        bodyHas(writes()[0]!.body, 'role_codes', ['ENG', 'ADMIN']),
      'POST có ADMIN phải gửi all_stations true',
    );
  });

  it('08-5.2: sửa người thường thành ADMIN thì PUT gửi true', async () => {
    const { writes } = mockApi();
    renderTab();
    await screen.findByTestId('user-row-102');
    await openEditReady(USER_B);
    fireEvent.click(check('Vai Quản Trị'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
    expectSafe(
      writes()[0]!.method === 'PUT' && writes()[0]!.body['all_stations'] === true,
      'PUT có ADMIN phải gửi all_stations true',
    );
  });

  it('08-8.1: chỉ sửa tên thì PUT giữ đủ giá trị gốc và không có khóa team_id, branch_ids', async () => {
    const { writes } = mockApi();
    renderTab();
    await screen.findByTestId('user-row-101');
    await openEditReady(USER_A);
    type('Họ và tên', 'Tên Đã Sửa');
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
    const { path, body } = writes()[0]!;
    expect(path).toBe('/users/101');
    expectSafe(body['email'] === 'a@example.com', 'PUT phải giữ email gốc');
    expectSafe(
      body['full_name'] === 'Tên Đã Sửa' &&
        body['phone'] === '0900000001' &&
        body['locale'] === 'en' &&
        body['locked'] === false &&
        body['all_stations'] === false &&
        body['customer_id'] === null &&
        bodyHas(body, 'role_codes', ['ENG', 'TEAM_LEAD']) &&
        bodyHas(body, 'station_ids', [10]),
      'PUT phải giữ đủ giá trị gốc còn lại',
    );
    expectSafe(
      body['team_id'] === undefined && body['branch_ids'] === undefined,
      'PUT không được gửi team_id, branch_ids khi không đổi',
    );
    await waitForSafe(noDialog, 'Hộp phải đóng');
    expectSafe(
      document.body.textContent?.includes('Đã lưu người dùng "Tên Đã Sửa"') === true,
      'Phải báo đã lưu',
    );
  });

  it('08-10.1: đổi khách hàng xóa chi nhánh cũ, gửi chi nhánh của khách hàng mới', async () => {
    const { writes } = mockApi();
    renderTab();
    await screen.findByTestId('user-row-103');
    await openEditReady(SIGNER);
    expectSafe(
      within(dialog()).queryByRole('checkbox', { name: 'Trạm 10' }) === null,
      'Không được hiện ô này',
    );
    await waitForSafe(() => check('Chi nhánh 11').checked === true, 'Ô chọn phải đúng trạng thái');
    await waitForSafe(
      () =>
        within(dialog()).getByRole<HTMLInputElement>('combobox', { name: 'Khách hàng' }).value ===
        'Khách 1',
      'Ô chọn phải hiện đúng tên',
    );
    chooseCustomer('Khách 2');
    await waitForSafe(() => check('Chi nhánh 21').checked === false, 'Ô chọn phải đúng trạng thái');
    fireEvent.click(check('Chi nhánh 21'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
    expectSafe(writes()[0]!.body['customer_id'] === 2, 'PUT phải gửi khách hàng mới');
    expectSafe(
      bodyHas(writes()[0]!.body, 'branch_ids', [21]),
      'PUT chỉ được gửi chi nhánh của khách hàng mới',
    );
  });

  it('08-10.2: tạo người ký không chọn chi nhánh gửi mảng rỗng, thiếu khách hàng thì chặn tại ô', async () => {
    const { writes } = mockApi();
    renderTab();
    await openCreate();
    type('Tên đăng nhập', 'ky.moi');
    type('Họ và tên', 'Người Ký Mới');
    fireEvent.click(check('Vai Người Ký'));
    fireEvent.click(saveButton());
    await within(dialog()).findByText(i18n.t('errors:SIGNER_CUSTOMER_REQUIRED'));
    expect(writes().length).toBe(0);
    await waitFor(() => chooseCustomer('Khách 1'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
    expectSafe(
      bodyHas(writes()[0]!.body, 'branch_ids', []) &&
        bodyHas(writes()[0]!.body, 'station_ids', []) &&
        writes()[0]!.body['customer_id'] === 1,
      'POST người ký phải gửi mảng chi nhánh rỗng',
    );
  });

  it('08-17.1: khóa rồi mở khóa gửi locked lần lượt true, false', async () => {
    const { writes } = mockApi();
    renderTab();
    await screen.findByTestId('user-row-101');
    for (const expected of [true, false]) {
      await openEditReady(USER_A);
      expect(check('Khóa tài khoản').checked).toBe(!expected);
      fireEvent.click(check('Khóa tài khoản'));
      fireEvent.click(saveButton());
      await waitForSafe(noDialog, 'Hộp phải đóng');
      expectSafe(
        writes()[writes().length - 1]?.body['locked'] === expected,
        'PUT phải gửi đúng trạng thái khóa',
      );
    }
    expect(writes().length).toBe(2);
  });

  const FIELD_BY_CODE: readonly [string, number, string | null, Record<string, unknown>?][] = [
    ['ADMIN_REQUIRES_ALL_STATIONS', 422, 'Tất cả trạm'],
    ['TEAM_MEMBER_OUT_OF_SCOPE', 422, 'Nhóm KTV', { user_ids: [ID_CANARY] }],
    ['TEAM_LEAD_NOT_ELIGIBLE', 422, 'Vai trò', { team_ids: [ID_CANARY] }],
    ['TEAM_LEAD_OUT_OF_SCOPE', 422, 'Trạm dịch vụ', { team_ids: [ID_CANARY] }],
    ['SIGNER_NO_STATIONS', 422, 'Trạm dịch vụ'],
    ['SIGNER_ROLE_EXCLUSIVE', 422, 'Vai trò'],
    ['ROLE_NOT_FOUND', 422, 'Vai trò', { role_codes: [RAW_CANARY] }],
    ['CONFLICT', 409, 'Tên đăng nhập', { field: 'username' }],
    // Ô khách hàng, chi nhánh đang ẩn với người nội bộ nên lỗi về thông báo chung.
    ['SIGNER_CUSTOMER_REQUIRED', 422, null],
    ['BRANCH_NOT_OF_CUSTOMER', 422, null],
    ['CUSTOMER_ONLY_FOR_SIGNER', 422, null],
    ['LAST_ADMIN', 422, null],
    ['CONFLICT', 409, null, { user_id: ID_CANARY }],
    ['RATE_LIMITED', 429, null, { reason: 'LOCK_TIMEOUT' }],
  ];

  it.each(FIELD_BY_CODE)(
    '08-E1: %s (%i) hiện đúng chỗ %s, giữ nháp, mở lại nút, không lộ dữ liệu thô',
    async (code, status, label, details) => {
      mockApi(undefined, (method) => {
        if (method === 'POST') {
          throw new ApiRequestError(status, code, RAW_CANARY, details);
        }
        return NOT_HANDLED;
      });
      renderTab();
      await fillInternal();
      fireEvent.click(saveButton());
      const messageKey = details?.['reason'] === 'LOCK_TIMEOUT' ? 'LOCK_TIMEOUT' : code;
      const expected = i18n.t(`errors:${messageKey}`);
      expectSafe(expected !== messageKey, 'Mã lỗi phải có bản dịch');
      await within(dialog()).findByText(expected);
      const alertText = within(dialog())
        .queryAllByRole('alert')
        .map((item) => item.textContent ?? '')
        .join(' ');
      if (label === null) {
        expectSafe(alertText.includes(expected), 'Lỗi phải hiện ở thông báo chung');
      } else {
        expectSafe(errorTextOf(label).includes(expected), 'Lỗi phải hiện tại đúng ô');
        expectSafe(!alertText.includes(expected), 'Lỗi của ô không được hiện ở thông báo chung');
      }
      expect(saveButton().disabled).toBe(false);
      expectSafe(
        field('Tên đăng nhập').value === 'moi.a' && check('Vai KTV').checked,
        'Phải giữ nguyên nháp',
      );
      const text = document.body.textContent ?? '';
      expectSafe(
        !text.includes(RAW_CANARY) && !text.includes(String(ID_CANARY)),
        'Không được hiện dữ liệu thô của lỗi',
      );
      const english = i18n.getFixedT('en')(`errors:${messageKey}`);
      await act(() => i18n.changeLanguage('en'));
      await within(dialog()).findByText(english);
    },
  );

  it.each([
    ['SIGNER_CUSTOMER_REQUIRED', 'Khách hàng'],
    ['BRANCH_NOT_OF_CUSTOMER', 'Chi nhánh'],
  ])('08-E1: %s khi sửa người ký hiện tại ô %s', async (code, label) => {
    mockApi(undefined, (method) => {
      if (method === 'PUT') {
        throw new ApiRequestError(422, code, RAW_CANARY);
      }
      return NOT_HANDLED;
    });
    renderTab();
    await screen.findByTestId('user-row-103');
    await openEditReady(SIGNER);
    fireEvent.click(saveButton());
    const expected = i18n.t(`errors:${code}`);
    await within(dialog()).findByText(expected);
    expectSafe(errorTextOf(label).includes(expected), 'Lỗi phải hiện tại đúng ô');
  });

  it('08-12.4: chưa chọn vai trò hay trạm thì chặn trước khi gửi và báo tại từng ô', async () => {
    const { writes } = mockApi();
    renderTab();
    await openCreate();
    type('Tên đăng nhập', 'moi.a');
    type('Họ và tên', 'Người Mới');
    fireEvent.click(saveButton());
    await within(dialog()).findByText('Vui lòng chọn ít nhất một vai trò.');
    expectSafe(
      errorTextOf('Trạm dịch vụ').includes('Vui lòng chọn ít nhất một trạm'),
      'Ô trạm phải báo lỗi',
    );
    expect(writes().length).toBe(0);
    expectExactIdSet(
      within(dialog())
        .getAllByRole<HTMLInputElement>('checkbox')
        .filter((item) => item.checked)
        .map((item) => item.name),
      [],
      'Không tự chọn mục nào',
    );
  });
});
