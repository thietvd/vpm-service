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
  genderItems,
  hasFieldError,
  ID_CANARY,
  makeContact,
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

const EDIT = 'Sửa liên hệ Liên Hệ Một';
const CREATE = 'Thêm liên hệ';
const GENDER = 'Giới tính';
const CATALOG_PATH = '/catalog/GENDER';
const INVALID_VI = 'Dữ liệu nhập chưa hợp lệ. Vui lòng kiểm tra lại.';
const INVALID_EN = 'The submitted data is invalid. Please review and try again.';

const genderBox = () => within(dialog()).getByRole<HTMLInputElement>('combobox', { name: GENDER });
const genderReady = () =>
  waitForSafe(() => !genderBox().disabled, 'Danh mục giới tính phải tải xong');

function genderOptions(): string[] {
  fireEvent.click(genderBox());
  const listbox = document.getElementById(genderBox().getAttribute('aria-controls') ?? '');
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

/** Danh mục có Nữ đã ngừng dùng. */
const femaleInactive = {
  handler: ({ path }: { path: string }) =>
    path === CATALOG_PATH ? genderItems(false) : NOT_HANDLED,
};

describe('ContactFormModal', () => {
  setupCustomerTests();

  it('10-6.2: tạo liên hệ chỉ có ô bắt buộc thì gửi đủ tám khóa, ô trống là null', async () => {
    const { writes } = await openModal(CREATE);
    await genderReady();
    type('Tên liên hệ', ' Liên Hệ Mới ');
    choose(dialog(), GENDER, 'Nữ');
    type('Di động', ' 0900000513 ');
    await save();
    expect(writes().length).toBe(1);
    expectSafe(
      writes()[0]!.path === '/customers/20/contacts' &&
        bodyIs(writes()[0]!.body, {
          name: 'Liên Hệ Mới',
          gender: 'FEMALE',
          title: null,
          duty: null,
          office_phone: null,
          mobile_phone: '0900000513',
          home_phone: null,
          email: null,
        }),
      'POST phải đủ tám khóa',
    );
    await screen.findByTestId('contact-row-902');
  });

  it('10-6.3: sửa riêng công việc thì các ô khác giữ nguyên, có base_version', async () => {
    const { writes } = await openModal(EDIT);
    type('Công việc phụ trách', 'Việc khác');
    await save();
    expectSafe(
      writes()[0]?.path === '/customers/20/contacts/51' &&
        bodyIs(writes()[0]!.body, {
          name: 'Liên Hệ Một',
          gender: 'MALE',
          title: 'Chức danh mẫu',
          duty: 'Việc khác',
          office_phone: '0900000512',
          mobile_phone: '0900000511',
          home_phone: null,
          email: 'lien.he.51@example.com',
          base_version: 1,
        }),
      'PUT chỉ được đổi công việc',
    );
  });

  it('10-6.4: thiếu tên, giới tính, di động và email sai thì báo đủ bốn ô, 0 lệnh ghi', async () => {
    const { writes } = await openModal(CREATE);
    await genderReady();
    type('Email', 'sai-dinh-dang');
    fireEvent.click(saveButton());
    expectSafe(
      ['Tên liên hệ', GENDER, 'Di động'].every((label) =>
        errorTextOf(label).includes('Vui lòng nhập trường này.'),
      ) && errorTextOf('Email').includes('Email không đúng định dạng.'),
      'Mỗi ô sai phải có lỗi riêng',
    );
    expect(writes().length).toBe(0);
  });

  it('10-6.5: sửa ô đang lỗi thì chỉ lỗi của ô đó mất', async () => {
    await openModal(CREATE);
    await genderReady();
    fireEvent.click(saveButton());
    type('Tên liên hệ', 'Tên');
    expectSafe(
      errorTextOf('Tên liên hệ') === '' &&
        errorTextOf('Di động').includes('Vui lòng nhập trường này.'),
      'Chỉ ô vừa sửa được hết lỗi',
    );
  });

  it('10-6.6: giới tính đã ngừng dùng không có trong lựa chọn khi bản ghi không dùng nó', async () => {
    await openModal(EDIT, femaleInactive);
    await genderReady();
    expectExactIdSet(genderOptions(), ['Nam'], 'Lựa chọn giới tính');
  });

  it('10-6.7: bản ghi đang dùng giới tính đã ngừng thì vẫn hiện, có ghi chú, chọn lại được', async () => {
    const { writes } = await openModal(EDIT, {
      ...femaleInactive,
      contacts: [makeContact({ gender: 'FEMALE' })],
    });
    await genderReady();
    expectSafe(genderBox().value === 'Nữ (đã ngừng dùng)', 'Mã đã ngừng phải có ghi chú');
    choose(dialog(), GENDER, 'Nam');
    choose(dialog(), GENDER, 'Nữ (đã ngừng dùng)');
    type('Chức danh', 'Chức danh khác');
    await save();
    expectSafe(writes()[0]?.body['gender'] === 'FEMALE', 'Phải gửi lại mã đang dùng');
  });

  it.each([
    ['500', apiError(500, 'INTERNAL_ERROR')],
    ['403', apiError(403, 'FORBIDDEN')],
  ] as const)(
    '10-6.8: danh mục giới tính trả %s thì chỉ khóa ô giới tính, giữ giá trị, thử lại được',
    async (_label, error) => {
      let fail = true;
      const { gets, writes } = await openModal(EDIT, {
        handler: ({ path }) => {
          if (path === CATALOG_PATH && fail) throw error;
          return NOT_HANDLED;
        },
      });
      const notice = await within(dialog()).findByTestId('source-error-contact-genders');
      expectSafe(
        genderBox().disabled && genderBox().value === 'MALE',
        'Ô giới tính phải khóa và giữ giá trị',
      );
      expect(field('Chức danh').disabled).toBe(false);

      fail = false;
      const before = gets(CATALOG_PATH).length;
      fireEvent.click(within(notice).getByRole('button', { name: 'Thử lại' }));
      await waitForSafe(() => !genderBox().disabled, 'Thử lại được thì mở ô giới tính');
      expect(gets(CATALOG_PATH).length).toBe(before + 1);
      expectSafe(genderBox().value === 'Nam', 'Phải hiện nhãn của giá trị cũ');
      expect(writes().length).toBe(0);
    },
  );

  it('10-6.9: danh mục giới tính đang lỗi vẫn lưu được ô khác, giới tính giữ nguyên', async () => {
    const { writes } = await openModal(EDIT, {
      handler: ({ path }) => {
        if (path === CATALOG_PATH) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    await within(dialog()).findByTestId('source-error-contact-genders');
    type('Chức danh', 'Chức danh khác');
    await save();
    expectSafe(
      writes()[0]?.body['title'] === 'Chức danh khác' && writes()[0]!.body['gender'] === 'MALE',
      'Chỉ chức danh được đổi',
    );
  });

  describe.each([
    { mode: 'tạo', openButton: CREATE, method: 'POST' },
    { mode: 'sửa', openButton: EDIT, method: 'PUT' },
  ] as const)('lỗi máy chủ khi $mode', ({ mode, openButton, method }) => {
    async function submitWith(error: unknown) {
      const api = await openModal(openButton, {
        handler: (request) => {
          if (request.method === method && request.path !== '/me/preferences') throw error;
          return NOT_HANDLED;
        },
      });
      await genderReady();
      type('Tên liên hệ', 'Tên Nháp');
      type('Di động', '0900000514');
      if (mode === 'tạo') choose(dialog(), GENDER, 'Nam');
      fireEvent.click(saveButton());
      await waitForSafe(
        () => api.writes().length === 1 && !saveButton().disabled,
        'Lỗi xong phải mở lại nút Lưu',
      );
      expectSafe(
        field('Tên liên hệ').value === 'Tên Nháp' && field('Di động').value === '0900000514',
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
        apiError(400, 'VALIDATION_FAILED', { issues: [{ path: ['mobile_phone'] }] }),
        'Di động',
        INVALID_VI,
        'Mobile',
        INVALID_EN,
      ],
      [
        '422 CATALOG_CODE_INACTIVE',
        apiError(422, 'CATALOG_CODE_INACTIVE', { field: 'gender', code: ID_CANARY }),
        GENDER,
        'Mã danh mục đang ngừng sử dụng.',
        'Gender',
        'The catalog code is inactive.',
      ],
    ] as const)(
      `10-E1.7 (${mode}): %s thì lỗi ở đúng ô, theo vi và en`,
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

    it(`10-E1.8 (${mode}): 400 nhiều ô thì mỗi ô một lỗi`, async () => {
      await submitWith(
        apiError(400, 'VALIDATION_FAILED', {
          issues: [{ path: ['office_phone'] }, { path: ['email'] }],
        }),
      );
      for (const label of ['Điện thoại văn phòng', 'Email']) {
        expectSafe(hasFieldError(label, INVALID_VI), 'Mỗi ô sai phải có lỗi');
      }
      await act(() => i18n.changeLanguage('en'));
      for (const label of ['Office phone', 'Email']) {
        expectSafe(hasFieldError(label, INVALID_EN), 'Mỗi ô sai phải có câu tiếng Anh');
      }
    });

    it.each([
      ['403', apiError(403, 'FORBIDDEN'), 'Bạn không có quyền', 'permission'],
      [
        '404',
        apiError(404, 'NOT_FOUND', { contact_id: ID_CANARY }),
        'Không tìm thấy dữ liệu',
        'not found',
      ],
      [
        '429 LOCK_TIMEOUT',
        apiError(429, 'RATE_LIMITED', { reason: 'LOCK_TIMEOUT' }),
        'Hệ thống đang bận',
        'busy',
      ],
    ] as const)(
      `10-E1.9 (${mode}): %s thì báo ở thông báo chung, theo vi và en`,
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
