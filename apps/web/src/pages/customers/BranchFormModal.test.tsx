import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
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
  makeBranch,
  mockCustomerApi,
  noDialog,
  NOT_HANDLED,
  pageShows,
  RAW_CANARY,
  renderCustomers,
  saveButton,
  setupCustomerTests,
  type,
  type MockOptions,
} from '../../../test/helpers/customers';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import i18n from '../../i18n';

const EDIT = 'Sửa chi nhánh Nhánh Một';
const TYPE = 'Loại chi nhánh';
const CATALOG_PATH = '/catalog/BRANCH_TYPE';
const INVALID_VI = 'Dữ liệu nhập chưa hợp lệ. Vui lòng kiểm tra lại.';
const INVALID_EN = 'The submitted data is invalid. Please review and try again.';

const typeBox = () => within(dialog()).getByRole<HTMLInputElement>('combobox', { name: TYPE });

function typeOptions(): string[] {
  fireEvent.click(typeBox());
  const listbox = document.getElementById(typeBox().getAttribute('aria-controls') ?? '');
  return Array.from(
    listbox?.querySelectorAll('[role="option"]') ?? [],
    (item) => item.textContent?.trim() ?? '',
  );
}

async function openModal(button: string, options?: MockOptions) {
  const api = mockCustomerApi(options);
  renderCustomers('/khach-hang/20');
  await clickReady(button);
  return api;
}

async function save(): Promise<void> {
  fireEvent.click(saveButton());
  await waitForSafe(noDialog, 'Lưu xong phải đóng hộp');
}

describe('BranchFormModal', () => {
  setupCustomerTests();

  it('10-5.1: tạo chi nhánh không chọn loại thì gửi null, đủ khóa', async () => {
    const { writes } = await openModal('Thêm chi nhánh');
    await waitForSafe(() => !typeBox().disabled, 'Danh mục loại phải tải xong');
    type('Tên chi nhánh', ' Nhánh Mới ');
    await save();
    expect(writes().length).toBe(1);
    expectSafe(
      writes()[0]!.path === '/customers/20/branches' &&
        bodyIs(writes()[0]!.body, {
          name: 'Nhánh Mới',
          address: null,
          type: null,
          cit_company: null,
          latitude: null,
          longitude: null,
        }),
      'POST phải đủ sáu khóa',
    );
    await screen.findByTestId('branch-row-901');
  });

  it.each([
    ['chọn loại khác', 'Ngoài chỗ', 'OFFSITE'],
    ['xóa loại', 'Không chọn', null],
  ] as const)('10-5.2: sửa, %s thì chỉ loại thay đổi', async (_label, option, expected) => {
    const { writes } = await openModal(EDIT);
    await waitForSafe(() => !typeBox().disabled, 'Danh mục loại phải tải xong');
    choose(dialog(), TYPE, option);
    await save();
    expectSafe(
      bodyIs(writes()[0]!.body, {
        name: 'Nhánh Một',
        address: 'Số 31 Đường Mẫu',
        type: expected,
        cit_company: 'CIT Mẫu',
        latitude: 21.5,
        longitude: 105.25,
        base_version: 1,
      }),
      'PUT chỉ được đổi loại',
    );
  });

  it('10-5.3: tọa độ 0, 0 gửi đúng số 0 và bảng hiện 0, 0', async () => {
    const { writes } = await openModal(EDIT);
    type('Vĩ độ', '0');
    type('Kinh độ', '0');
    await save();
    expectSafe(
      writes()[0]?.body['latitude'] === 0 && writes()[0]?.body['longitude'] === 0,
      'Phải gửi đúng số 0',
    );
    await waitForSafe(
      () => screen.getByTestId('branch-row-31').textContent?.includes('0, 0') === true,
      'Bảng phải hiện tọa độ 0, 0',
    );
  });

  it('10-5.4: mở sửa chi nhánh có tọa độ 0 thì ô hiện 0, không trống', async () => {
    await openModal(EDIT, { branches: [makeBranch({ latitude: 0, longitude: 0 })] });
    expectSafe(
      field('Vĩ độ').value === '0' && field('Kinh độ').value === '0',
      'Ô tọa độ phải hiện 0',
    );
  });

  it('10-5.5: tọa độ sai biên và thiếu tên thì báo đủ ba ô, 0 lệnh ghi', async () => {
    const { writes } = await openModal('Thêm chi nhánh');
    type('Vĩ độ', '90.0001');
    type('Kinh độ', '1,5');
    fireEvent.click(saveButton());
    expectSafe(
      errorTextOf('Tên chi nhánh').includes('Vui lòng nhập trường này.') &&
        errorTextOf('Vĩ độ').includes('Vĩ độ phải từ -90 đến 90.') &&
        errorTextOf('Kinh độ').includes('Tọa độ phải là số'),
      'Mỗi ô sai phải có lỗi riêng',
    );
    expect(writes().length).toBe(0);
  });

  it('10-5.6: loại đã ngừng dùng không có trong lựa chọn khi bản ghi không dùng nó', async () => {
    await openModal(EDIT);
    await waitForSafe(() => !typeBox().disabled, 'Danh mục loại phải tải xong');
    expectExactIdSet(typeOptions(), ['Không chọn', 'Tại chỗ', 'Ngoài chỗ'], 'Lựa chọn loại');
  });

  it('10-5.7: bản ghi đang dùng loại đã ngừng thì vẫn hiện, có ghi chú, chọn lại được', async () => {
    const { writes } = await openModal(EDIT, { branches: [makeBranch({ type: 'TEST' })] });
    await waitForSafe(() => !typeBox().disabled, 'Danh mục loại phải tải xong');
    expectSafe(typeBox().value === 'Chạy thử (đã ngừng dùng)', 'Loại đã ngừng phải có ghi chú');
    choose(dialog(), TYPE, 'Tại chỗ');
    choose(dialog(), TYPE, 'Chạy thử (đã ngừng dùng)');
    type('Địa chỉ', 'Số 99 Đường Mẫu');
    await save();
    expectSafe(writes()[0]?.body['type'] === 'TEST', 'Phải gửi lại loại đang dùng');
  });

  it.each([
    ['500', apiError(500, 'INTERNAL_ERROR')],
    ['403', apiError(403, 'FORBIDDEN')],
  ] as const)(
    '10-5.8: danh mục loại trả %s thì chỉ khóa ô loại, giữ giá trị, thử lại được, vẫn lưu ô khác',
    async (_label, error) => {
      let fail = true;
      const { gets, writes } = await openModal(EDIT, {
        handler: ({ path }) => {
          if (path === CATALOG_PATH && fail) throw error;
          return NOT_HANDLED;
        },
      });
      const notice = await within(dialog()).findByTestId('source-error-branch-types');
      expectSafe(
        typeBox().disabled && typeBox().value === 'ONSITE',
        'Ô loại phải khóa và giữ giá trị',
      );
      expect(field('Địa chỉ').disabled).toBe(false);

      fail = false;
      const before = gets(CATALOG_PATH).length;
      fireEvent.click(within(notice).getByRole('button', { name: 'Thử lại' }));
      await waitForSafe(() => !typeBox().disabled, 'Thử lại được thì mở ô loại');
      expect(gets(CATALOG_PATH).length).toBe(before + 1);
      expectSafe(typeBox().value === 'Tại chỗ', 'Phải hiện nhãn của giá trị cũ');
      expect(writes().length).toBe(0);
    },
  );

  it('10-5.9: danh mục loại đang lỗi vẫn lưu được ô khác, loại giữ nguyên', async () => {
    const { writes } = await openModal(EDIT, {
      handler: ({ path }) => {
        if (path === CATALOG_PATH) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    await within(dialog()).findByTestId('source-error-branch-types');
    type('Địa chỉ', 'Số 99 Đường Mẫu');
    await save();
    expectSafe(
      writes()[0]?.body['address'] === 'Số 99 Đường Mẫu' && writes()[0]?.body['type'] === 'ONSITE',
      'Chỉ địa chỉ được đổi',
    );
  });

  describe.each([
    { mode: 'tạo', openButton: 'Thêm chi nhánh', method: 'POST' },
    { mode: 'sửa', openButton: EDIT, method: 'PUT' },
  ] as const)('lỗi máy chủ khi $mode', ({ mode, openButton, method }) => {
    async function submitWith(error: unknown) {
      const api = await openModal(openButton, {
        handler: (request) => {
          if (request.method === method && request.path !== '/me/preferences') throw error;
          return NOT_HANDLED;
        },
      });
      type('Tên chi nhánh', 'Tên Nháp');
      type('Vĩ độ', '-1.5');
      fireEvent.click(saveButton());
      await waitForSafe(
        () => api.writes().length === 1 && !saveButton().disabled,
        'Lỗi xong phải mở lại nút Lưu',
      );
      expectSafe(
        field('Tên chi nhánh').value === 'Tên Nháp' && field('Vĩ độ').value === '-1.5',
        'Phải giữ nguyên nháp',
      );
      expectSafe(
        !pageShows(RAW_CANARY) && !pageShows(String(ID_CANARY)) && !pageShows('Đã lưu'),
        'Không được hiện message, id hay báo đã lưu',
      );
    }

    const alertText = () => within(dialog()).queryByRole('alert')?.textContent ?? '';

    it.each([
      [
        '400 một ô',
        apiError(400, 'VALIDATION_FAILED', { issues: [{ path: ['latitude'] }] }),
        'Vĩ độ',
        INVALID_VI,
        'Latitude',
        INVALID_EN,
      ],
      [
        '422 CATALOG_CODE_INACTIVE',
        apiError(422, 'CATALOG_CODE_INACTIVE', { field: 'type', code: ID_CANARY }),
        TYPE,
        'Mã danh mục đang ngừng sử dụng.',
        'Branch type',
        'The catalog code is inactive.',
      ],
    ] as const)(
      `10-E1.4 (${mode}): %s thì lỗi ở đúng ô, theo vi và en`,
      async (_label, error, label, text, labelEn, textEn) => {
        await submitWith(error);
        expectSafe(
          hasFieldError(label, text) && alertText() === '',
          'Lỗi phải ở đúng ô, không ở thông báo chung',
        );
        await act(() => i18n.changeLanguage('en'));
        expectSafe(
          hasFieldError(labelEn, textEn) && alertText() === '',
          'Tiếng Anh cũng phải đúng câu ở đúng ô',
        );
      },
    );

    it(`10-E1.5 (${mode}): 400 nhiều ô thì mỗi ô một lỗi`, async () => {
      await submitWith(
        apiError(400, 'VALIDATION_FAILED', {
          issues: [{ path: ['name'] }, { path: ['cit_company'] }],
        }),
      );
      for (const label of ['Tên chi nhánh', 'Công ty CIT']) {
        expectSafe(hasFieldError(label, INVALID_VI), 'Mỗi ô sai phải có lỗi');
      }
      await act(() => i18n.changeLanguage('en'));
      for (const label of ['Branch name', 'CIT company']) {
        expectSafe(hasFieldError(label, INVALID_EN), 'Mỗi ô sai phải có câu tiếng Anh');
      }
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
      `10-E1.6 (${mode}): %s thì báo ở thông báo chung, theo vi và en`,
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
