import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  apiError,
  bodyIs,
  choose,
  clickReady,
  dialog,
  errorTextOf,
  field,
  hasFieldError,
  ID_CANARY,
  mockCustomerApi,
  noDialog,
  NOT_HANDLED,
  pageShows,
  RAW_CANARY,
  renderCustomers,
  saveButton,
  setupCustomerTests,
  type,
} from '../../../test/helpers/customers';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import i18n from '../../i18n';

const activeBox = () =>
  within(dialog()).getByRole<HTMLInputElement>('checkbox', { name: 'Đang hoạt động' });

async function openEdit(): Promise<void> {
  await screen.findByTestId('customer-info');
  await clickReady('Sửa thông tin');
}

const INVALID_VI = 'Dữ liệu nhập chưa hợp lệ. Vui lòng kiểm tra lại.';
const INVALID_EN = 'The submitted data is invalid. Please review and try again.';

const MODES = [
  { mode: 'tạo', path: '/khach-hang', openButton: 'Tạo khách hàng', method: 'POST' },
  { mode: 'sửa', path: '/khach-hang/20', openButton: 'Sửa thông tin', method: 'PUT' },
] as const;

describe('CustomerFormModal', () => {
  setupCustomerTests();

  it('10-4.3: sửa riêng mức thì PUT vẫn đủ khóa, giữ nguyên tên khác, địa chỉ, email', async () => {
    const { writes } = mockCustomerApi();
    renderCustomers('/khach-hang/20');
    await openEdit();
    choose(dialog(), 'Mức khách hàng', 'Trung bình');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Lưu xong phải đóng hộp');
    expect(writes().length).toBe(1);
    expectSafe(
      writes()[0]!.path === '/customers/20' &&
        bodyIs(writes()[0]!.body, {
          name: 'Khách Hai Mươi',
          alias: 'K20',
          register_address: 'Số 20 Đường Mẫu',
          email: 'khach.20@example.com',
          level: 'MEDIUM',
          active: true,
          base_version: 1,
        }),
      'PUT chỉ được đổi mức',
    );
  });

  it('10-4.4: chọn "Chưa xếp mức" thì gửi null', async () => {
    const { writes } = mockCustomerApi();
    renderCustomers('/khach-hang/20');
    await openEdit();
    choose(dialog(), 'Mức khách hàng', 'Chưa xếp mức');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Lưu xong phải đóng hộp');
    expectSafe(writes()[0]?.body['level'] === null, 'Mức phải được gửi là null');
  });

  it('10-4.5: ngừng dùng thì gửi active = false và màn hiện trạng thái mới', async () => {
    const { writes } = mockCustomerApi();
    renderCustomers('/khach-hang/20');
    await openEdit();
    fireEvent.click(activeBox());
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows('Ngừng hoạt động'), 'Trạng thái mới phải hiện');
    expectSafe(writes()[0]?.body['active'] === false, 'Phải gửi active = false');
  });

  it('10-F4.7: thiếu cả tên và địa chỉ thì báo ở cả hai ô, 0 lệnh ghi', async () => {
    const { writes } = mockCustomerApi();
    renderCustomers();
    await clickReady('Tạo khách hàng');
    fireEvent.click(saveButton());
    for (const label of ['Tên khách hàng', 'Địa chỉ đăng ký']) {
      expectSafe(
        errorTextOf(label).includes('Vui lòng nhập trường này.'),
        'Mỗi ô thiếu phải có lỗi riêng',
      );
    }
    expect(writes().length).toBe(0);
    type('Tên khách hàng', 'Khách Mới');
    expectSafe(
      !errorTextOf('Tên khách hàng').includes('Vui lòng') &&
        errorTextOf('Địa chỉ đăng ký').includes('Vui lòng'),
      'Sửa ô nào thì chỉ hết lỗi ô đó',
    );
  });

  describe.each(MODES)('lỗi máy chủ khi $mode', ({ mode, path, openButton, method }) => {
    /** Mở hộp, nhập nháp, bấm Lưu và nhận lỗi. */
    async function submitWith(error: unknown) {
      const api = mockCustomerApi({
        handler: (request) => {
          if (request.method === method && request.path.startsWith('/customers')) throw error;
          return NOT_HANDLED;
        },
      });
      renderCustomers(path);
      await clickReady(openButton);
      type('Tên khách hàng', 'Tên Nháp');
      type('Địa chỉ đăng ký', 'Địa Chỉ Nháp');
      type('Email', 'nhap@example.com');
      fireEvent.click(saveButton());
      await waitForSafe(
        () => api.writes().length === 1 && !saveButton().disabled,
        'Lỗi xong phải mở lại nút Lưu',
      );
      expectSafe(
        field('Tên khách hàng').value === 'Tên Nháp' &&
          field('Địa chỉ đăng ký').value === 'Địa Chỉ Nháp' &&
          field('Email').value === 'nhap@example.com',
        'Phải giữ nguyên nháp',
      );
      expectSafe(
        !pageShows(RAW_CANARY) && !pageShows(String(ID_CANARY)) && !pageShows('Đã lưu'),
        'Không được hiện message, id hay báo đã lưu',
      );
    }

    const alertText = () => within(dialog()).queryByRole('alert')?.textContent ?? '';

    it(`10-E1.1 (${mode}): 400 một ô thì lỗi ở đúng ô đó`, async () => {
      await submitWith(
        apiError(400, 'VALIDATION_FAILED', { issues: [{ path: ['email'], message: RAW_CANARY }] }),
      );
      expectSafe(
        hasFieldError('Email', INVALID_VI) && alertText() === '',
        'Lỗi phải ở ô Email, không ở thông báo chung',
      );
      await act(() => i18n.changeLanguage('en'));
      expectSafe(
        hasFieldError('Email', INVALID_EN) && alertText() === '',
        'Tiếng Anh cũng phải đúng câu ở ô Email',
      );
    });

    it(`10-E1.2 (${mode}): 400 nhiều ô thì mỗi ô một lỗi`, async () => {
      await submitWith(
        apiError(400, 'VALIDATION_FAILED', {
          issues: [
            { path: ['name'], message: RAW_CANARY },
            { path: ['register_address'], message: RAW_CANARY },
          ],
        }),
      );
      for (const label of ['Tên khách hàng', 'Địa chỉ đăng ký']) {
        expectSafe(hasFieldError(label, INVALID_VI), 'Mỗi ô sai phải có lỗi');
      }
      expectSafe(errorTextOf('Email') === '', 'Ô đúng không được có lỗi');
      await act(() => i18n.changeLanguage('en'));
      for (const label of ['Customer name', 'Registered address']) {
        expectSafe(hasFieldError(label, INVALID_EN), 'Mỗi ô sai phải có câu tiếng Anh');
      }
      expectSafe(errorTextOf('Email') === '', 'Ô đúng không được có lỗi ở tiếng Anh');
    });

    it.each([
      ['403', apiError(403, 'FORBIDDEN'), 'Bạn không có quyền', 'permission'],
      [
        '404',
        apiError(404, 'CUSTOMER_NOT_FOUND', { customer_id: ID_CANARY }),
        'Không tìm thấy khách hàng',
        'not found',
      ],
      [
        '429 LOCK_TIMEOUT',
        apiError(429, 'RATE_LIMITED', { reason: 'LOCK_TIMEOUT' }),
        'Hệ thống đang bận',
        'busy',
      ],
    ] as const)(
      `10-E1.3 (${mode}): %s thì báo ở thông báo chung, theo vi và en`,
      async (_label, error, vi, en) => {
        await submitWith(error);
        expectSafe(alertText().includes(vi), 'Thông báo chung phải đúng câu tiếng Việt');
        await act(() => i18n.changeLanguage('en'));
        expectSafe(
          alertText().toLowerCase().includes(en) && !alertText().includes(vi),
          'Thông báo chung phải đúng câu tiếng Anh',
        );
      },
    );
  });
});
