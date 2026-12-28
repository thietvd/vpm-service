import { act, fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  apiError,
  buttons,
  CHANGE_MODE,
  CLEAN,
  CONFLICT_TEXT,
  control,
  describedBy,
  dialogButton,
  DIRTY,
  DRAFT_NAME,
  enabled,
  errorOf,
  expectBody,
  HOURS,
  isDialogOpen,
  isFormShown,
  LOCKED,
  makeTemplate,
  MODE_TITLE,
  modeOption,
  NAME,
  openDialog,
  pageButton,
  pageShows,
  press,
  readCache,
  SAVE,
  SENDER_ONE,
  SENDER_TWO,
  senderCount,
  senderInput,
  settle,
  setupDetail,
  setupTemplateTests,
  typeSender,
  typeText,
  UNCHANGED_INPUT,
} from '../../../test/helpers/email-templates';
import { waitForSafe } from '../../../test/helpers/safe-dom';

const SAVED = 'Đã lưu mẫu email.';
/** Khối này có đang hiện chuỗi không. Chỉ trả đúng, sai để lỗi không in nội dung trang. */
const blockShows = (testId: string, text: string) =>
  screen.queryByTestId(testId)?.textContent?.includes(text) === true;
const expectVersion = (version: number) =>
  expectSafe(
    blockShows('email-template-header', `Phiên bản${version}`),
    'Đầu trang phải hiện đúng phiên bản',
  );
const save = () => press(pageButton, SAVE);

describe('EmailTemplateDetailPage: biểu mẫu (EM-04)', { timeout: 15_000 }, () => {
  setupTemplateTests();

  it('T07-02: sửa một tên cột rồi lưu thì thân gửi đúng khóa của schema, không có regex', async () => {
    const { writes, gets } = await setupDetail();
    expect(enabled()).toEqual(CLEAN);
    typeText('Bước', 'Cột Bước Mới');
    expect(enabled()).toEqual(DIRTY);
    await save();
    await waitForSafe(() => pageShows(SAVED), 'Phải báo đã lưu');
    await settle();
    expect(writes().map(({ method, path }) => `${method} ${path}`)).toEqual([
      'PUT /emails/templates/7',
    ]);
    expectBody(
      writes()[0],
      { ...UNCHANGED_INPUT, columns: { ...UNCHANGED_INPUT.columns, step: 'Cột Bước Mới' } },
      'Thân PUT phải đúng',
    );
    expect(gets().length).toBe(2);
    expect(enabled()).toEqual(CLEAN);
    expectVersion(4);
    expect(control('Bước').value).toBe('Cột Bước Mới');
  });

  it('T07-02: thêm, xóa người gửi, tắt DMARC, đổi khoảng lặp thì thân gửi đủ các thay đổi', async () => {
    const { writes } = await setupDetail();
    fireEvent.click(buttons('Xóa địa chỉ người gửi 1')[0]!);
    fireEvent.click(buttons('Thêm người gửi')[0]!);
    typeSender(2, ' Canh.Bao.3@Example.com ');
    expectSafe(!pageShows('thư giả mạo người gửi'), 'Đang chặn thì không cảnh báo');
    fireEvent.click(control('Chặn thư không đạt kiểm tra DMARC'));
    expectSafe(pageShows('thư giả mạo người gửi'), 'Tắt chặn thì phải cảnh báo');
    typeText(HOURS, '48');
    await save();
    await waitForSafe(() => writes().length === 1, 'Phải gửi một lệnh');
    expectBody(
      writes()[0],
      {
        ...UNCHANGED_INPUT,
        senders: [SENDER_TWO, 'canh.bao.3@example.com'],
        require_dmarc_pass: false,
        repeat_window_hours: 48,
      },
      'Thân PUT phải đúng',
    );
  });

  describe('T07-03: nháp sai thì báo đúng ô, 0 PUT', () => {
    const DUPLICATE = 'Tên cột này trùng với một cột khác.';

    it.each([
      ['khác hoa thường', 'CỘT THÁP'],
      ['khác khoảng trắng', 'Cột   Tháp'],
    ])('hai tên cột chỉ %s: lỗi ở cả hai ô, sửa một ô thì hết cả hai', async (_name, value) => {
      const { writes } = await setupDetail();
      typeText('Bước', value);
      await save();
      expect([describedBy('Bước'), describedBy('Tháp')]).toEqual([DUPLICATE, DUPLICATE]);
      expect(describedBy('Liên hệ').trim()).toBe('');
      typeText('Tháp', 'Cột Khác');
      expect([describedBy('Bước').trim(), describedBy('Tháp').trim()]).toEqual(['', '']);
      expect(writes().length).toBe(0);
    });

    it('người gửi trùng, sai định dạng, dòng trống: lỗi đúng dòng', async () => {
      const { writes } = await setupDetail();
      for (let row = 3; row <= 5; row += 1) fireEvent.click(buttons('Thêm người gửi')[0]!);
      typeSender(3, SENDER_ONE.toUpperCase());
      typeSender(4, 'khong-phai-email');
      await save();
      expect([1, 2, 3, 4, 5].map((row) => errorOf(senderInput(row)).trim())).toEqual([
        'Địa chỉ này bị nhập trùng.',
        '',
        'Địa chỉ này bị nhập trùng.',
        'Địa chỉ email không hợp lệ.',
        'Nhập địa chỉ hoặc xóa dòng này.',
      ]);
      typeSender(3, 'canh.bao.3@example.com');
      expectSafe(errorOf(senderInput(1)).trim() === '', 'Hết trùng thì lỗi của cả hai dòng mất');
      expect(writes().length).toBe(0);
    });

    it('0 người gửi: dòng cuối vẫn xóa chữ được, lưu thì báo cần ít nhất một', async () => {
      const { writes } = await setupDetail({ templates: [makeTemplate({ sender: [SENDER_ONE] })] });
      expect(buttons('Xóa địa chỉ người gửi 1')[0]!.disabled).toBe(true);
      typeSender(1, '');
      await save();
      expectSafe(
        blockShows('template-senders', 'Cần ít nhất một địa chỉ người gửi.'),
        'Nhóm người gửi phải báo cần ít nhất một địa chỉ',
      );
      expect(writes().length).toBe(0);
    });

    it('đủ 20 người gửi thì khóa nút thêm', async () => {
      const sender = Array.from({ length: 19 }, (_, index) => `gui.${index}@example.com`);
      await setupDetail({ templates: [makeTemplate({ sender })] });
      fireEvent.click(buttons('Thêm người gửi')[0]!);
      expect(senderCount()).toBe(20);
      expect(buttons('Thêm người gửi')[0]!.disabled).toBe(true);
    });

    it.each(['0', '169', ''])('khoảng lặp "%s"', async (value) => {
      const { writes } = await setupDetail();
      typeText(HOURS, value);
      await save();
      expect(describedBy(HOURS)).toContain('Nhập số giờ nguyên từ 1 đến 168.');
      expect(writes().length).toBe(0);
    });

    it.each([
      ['tên mẫu trống', NAME, ' ', 'Không được để trống.'],
      ['tên mẫu quá dài', NAME, 'a'.repeat(101), 'Tên mẫu dài tối đa 100 ký tự.'],
      ['tên cột trống', 'Tháp', '', 'Không được để trống.'],
      ['tên cột quá dài', 'Tháp', 'a'.repeat(61), 'Tên cột dài tối đa 60 ký tự.'],
    ])('%s', async (_name, label, value, text) => {
      const { writes } = await setupDetail();
      typeText(label, value);
      await save();
      expect(describedBy(label)).toContain(text);
      expect(writes().length).toBe(0);
    });
  });

  describe('T07-04: 409 khi lưu', () => {
    const conflict = async (reload: 'serve' | 'hold' | Error = 'serve') => {
      const view = await setupDetail();
      typeText(NAME, DRAFT_NAME);
      view.editElsewhere({ name: 'Tên người khác đặt' });
      view.state.getAfterWrite = reload;
      await save();
      await waitForSafe(() => pageShows(CONFLICT_TEXT), 'Phải báo mẫu đã đổi');
      await settle();
      expect(control(NAME).value).toBe(DRAFT_NAME);
      expect(enabled()).toEqual(LOCKED);
      return view;
    };

    it('giữ nháp, khóa ba nút, tải bản mới rồi mới sửa tiếp được', async () => {
      const { writes } = await conflict();
      await press(pageButton, 'Tải bản mới');
      expect(control(NAME).value).toBe('Tên người khác đặt');
      expect(enabled()).toEqual(CLEAN);
      typeText(NAME, DRAFT_NAME);
      await save();
      await waitForSafe(() => pageShows(SAVED), 'Lưu lại phải được');
      expect(writes().map(({ body }) => body['base_version'])).toEqual([3, 4]);
    });

    it('[Hồi quy] GET tải lại đang chờ thì chưa tải được bản mới, vẫn khóa', async () => {
      const { release } = await conflict('hold');
      expect(pageButton('Tải bản mới')?.disabled).toBe(true);
      await release('heldGet');
      expect(enabled()).toEqual(LOCKED);
      await press(pageButton, 'Tải bản mới');
      expect(enabled()).toEqual(CLEAN);
    });

    it('[Hồi quy] GET tải lại lỗi thì vẫn khóa và có nút tải lại', async () => {
      const { state } = await conflict(apiError(500, 'INTERNAL_ERROR'));
      state.get = 'serve';
      await press(pageButton, 'Tải lại');
      await settle();
      expect(enabled()).toEqual(LOCKED);
      await press(pageButton, 'Tải bản mới');
      expect(control(NAME).value).toBe('Tên người khác đặt');
      expect(enabled()).toEqual(CLEAN);
    });
  });

  describe('T07-05: lỗi của lệnh lưu hiện đúng chỗ, nháp còn', () => {
    const attempt = async (error: Error) => {
      const view = await setupDetail();
      typeText(NAME, DRAFT_NAME);
      view.state.write = error;
      await save();
      await settle();
      return view;
    };

    it('EMAIL_SENDER_TAKEN hiện ở nhóm người gửi, không có câu chung, sửa người gửi thì mất', async () => {
      await attempt(apiError(422, 'EMAIL_SENDER_TAKEN', { field: 'senders' }));
      const text = 'Địa chỉ người gửi đã thuộc một mẫu email khác.';
      expectSafe(blockShows('template-senders', text), 'Lỗi phải hiện ở nhóm người gửi');
      expect((document.body.textContent ?? '').split(text).length - 1).toBe(1);
      expect(control(NAME).value).toBe(DRAFT_NAME);
      expect(enabled()).toEqual(DIRTY);
      typeSender(1, 'canh.bao.9@example.com');
      expectSafe(!blockShows('template-senders', text), 'Sửa người gửi thì lỗi phải mất');
    });

    it('lỗi kiểm của máy chủ theo đường dẫn hiện ở đúng ô', async () => {
      await attempt(
        apiError(400, 'VALIDATION_FAILED', { issues: [{ path: ['columns', 'tower'] }] }),
      );
      expect(describedBy('Tháp')).toContain('Dữ liệu nhập chưa hợp lệ.');
    });

    it.each([
      [403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này.'],
      [429, 'RATE_LIMITED', 'Bạn thao tác quá nhanh.'],
      [500, 'INTERNAL_ERROR', 'Máy chủ gặp sự cố.'],
    ])('%i %s hiện câu chung', async (status, code, text) => {
      await attempt(apiError(status, code));
      expectSafe(pageShows(text), 'Phải hiện câu chung của mã lỗi');
      expect(control(NAME).value).toBe(DRAFT_NAME);
      expect(enabled()).toEqual(DIRTY);
    });

    it('mất mạng thì hiện câu về mạng', async () => {
      await attempt(new TypeError('Failed to fetch'));
      expectSafe(pageShows('Không thể kết nối tới máy chủ.'), 'Phải hiện câu về mạng');
      expect(enabled()).toEqual(DIRTY);
    });

    it('404 thì về danh sách', async () => {
      const { router } = await attempt(apiError(404, 'NOT_FOUND'));
      expect(router().pathname).toBe('/mau-email');
    });
  });

  describe('vòng đời của nháp', () => {
    it('đang lưu và chờ tải lại thì khóa cả biểu mẫu lẫn ba nút, tải xong mới mở', async () => {
      const { state, release } = await setupDetail();
      typeText(NAME, DRAFT_NAME);
      state.write = 'hold';
      state.getAfterWrite = 'hold';
      await save();
      expect(enabled()).toEqual(LOCKED);
      await release('heldWrite');
      expectSafe(pageShows(SAVED), 'Lưu xong phải báo ngay');
      expect(enabled()).toEqual(LOCKED);
      await release('heldGet');
      expect(enabled()).toEqual(CLEAN);
    });

    it('lưu xong mà tải lại lỗi thì vẫn khóa, có nút tải lại, tải được thì mở', async () => {
      const { state, writes } = await setupDetail();
      typeText(NAME, DRAFT_NAME);
      state.getAfterWrite = apiError(500, 'INTERNAL_ERROR');
      await save();
      await waitForSafe(() => pageShows('Chưa tải lại được mẫu'), 'Phải báo chưa tải lại được');
      expectSafe(pageShows(SAVED), 'Vẫn phải nói là đã lưu');
      expect(enabled()).toEqual(LOCKED);
      state.get = 'serve';
      state.getAfterWrite = null;
      await press(pageButton, 'Tải lại');
      await settle();
      expect(enabled()).toEqual(CLEAN);
      expect(writes().length).toBe(1);
    });

    it('chưa sửa gì mà GET nền có bản mới thì hiện bản mới', async () => {
      const { editElsewhere, refetch } = await setupDetail();
      editElsewhere({ name: 'Bản mới một' });
      await refetch();
      expect(control(NAME).value).toBe('Bản mới một');
      expect(enabled()).toEqual(CLEAN);
    });

    it('bỏ thay đổi khi không có bản mới thì về đúng bản gốc, 0 PUT', async () => {
      const { writes } = await setupDetail();
      typeText(NAME, DRAFT_NAME);
      await press(pageButton, 'Bỏ thay đổi');
      expect(control(NAME).value).toBe('Mẫu thử');
      expect(enabled()).toEqual(CLEAN);
      expectVersion(3);
      expect(writes().length).toBe(0);
    });

    it.each([
      [403, 'FORBIDDEN'],
      [404, 'NOT_FOUND'],
    ])(
      '[Hồi quy] GET nền trả %i khi đang có nháp thì nháp mất, chỉ còn trang lỗi, 0 PUT',
      async (status, code) => {
        const { state, refetch, writes, router } = await setupDetail();
        typeText(NAME, DRAFT_NAME);
        state.get = apiError(status, code);
        await refetch();
        expectSafe(!pageShows(DRAFT_NAME) && !isFormShown(), 'Nháp phải mất');
        expect(buttons('Thử lại').length).toBe(1);
        expect(pageButton(SAVE) === undefined).toBe(true);
        expect(router().pathname).toBe('/mau-email/7');
        expect(writes().length).toBe(0);
      },
    );
  });

  describe('nháp dựng từ bản 3, GET nền trả bản 4', () => {
    const NEWER = 'Bản bốn';
    const draftThenNewer = async () => {
      const view = await setupDetail();
      typeText(NAME, DRAFT_NAME);
      view.editElsewhere({ name: NEWER });
      await view.refetch();
      expect(control(NAME).value).toBe(DRAFT_NAME);
      expect(enabled()).toEqual(DIRTY);
      expectVersion(3);
      return view;
    };
    const expectNewer = () => {
      expect(control(NAME).value).toBe(NEWER);
      expect(enabled()).toEqual(CLEAN);
      expectVersion(4);
    };

    it('[Hồi quy] sửa tiếp rồi lưu thì vẫn gửi base_version 3 và nhận 409', async () => {
      const { writes } = await draftThenNewer();
      typeText('Bước', 'Cột Bước Mới');
      await save();
      await waitForSafe(() => pageShows(CONFLICT_TEXT), 'Phải báo mẫu đã đổi');
      expect(writes().map(({ body }) => body['base_version'])).toEqual([3]);
    });

    it('bấm "Bỏ thay đổi" thì hiện bản 4, sửa rồi lưu gửi base_version 4', async () => {
      const { writes } = await draftThenNewer();
      await press(pageButton, 'Bỏ thay đổi');
      expectNewer();
      typeText(NAME, DRAFT_NAME);
      await save();
      await waitForSafe(() => pageShows(SAVED), 'Lưu phải được');
      expect(writes().map(({ body }) => body['base_version'])).toEqual([4]);
    });

    it('tự gõ lại về giá trị bản 3 thì chuyển sang bản 4, đổi chế độ gửi base_version 4', async () => {
      const { writes } = await draftThenNewer();
      typeText('Bước', 'Cột Bước Mới');
      typeText(NAME, 'Mẫu thử');
      expect(enabled()).toEqual(DIRTY);
      typeText('Bước', 'Cột Bước');
      expectNewer();
      await openDialog(CHANGE_MODE, MODE_TITLE);
      fireEvent.click(modeOption('OFF'));
      await press(dialogButton, 'Lưu chế độ');
      await waitForSafe(() => !isDialogOpen(), 'Đổi chế độ phải được');
      expectBody(writes()[0], { base_version: 4, mode: 'OFF' }, 'Phải dùng phiên bản mới');
    });

    it('lưu lỗi 500 rồi bấm "Bỏ thay đổi" thì vẫn hiện bản 4 đã về trước lúc lưu', async () => {
      const { state } = await draftThenNewer();
      state.write = apiError(500, 'INTERNAL_ERROR');
      await save();
      await waitForSafe(() => pageShows('Máy chủ gặp sự cố.'), 'Phải báo lỗi');
      expect(control(NAME).value).toBe(DRAFT_NAME);
      await press(pageButton, 'Bỏ thay đổi');
      expectNewer();
    });

    it('[Hồi quy] bản về trong lúc ghi thì không áp vào nháp, bỏ nháp vẫn về bản 3', async () => {
      const { state, editElsewhere, refetch, reject } = await setupDetail();
      typeText(NAME, DRAFT_NAME);
      state.write = 'hold';
      await save();
      editElsewhere({ name: NEWER });
      await refetch();
      await reject('heldWrite', apiError(500, 'INTERNAL_ERROR'));
      expect(control(NAME).value).toBe(DRAFT_NAME);
      await press(pageButton, 'Bỏ thay đổi');
      expect(control(NAME).value).toBe('Mẫu thử');
      expectVersion(3);
    });

    it('GET nền không có bản mới: gõ dở mà nháp thoáng sạch thì ô đang gõ vẫn giữ tiêu điểm', async () => {
      const { refetch } = await setupDetail();
      const input = control(NAME);
      input.focus();
      typeText(NAME, DRAFT_NAME);
      await refetch();
      typeText(NAME, 'Mẫu thử');
      expect(enabled()).toEqual(CLEAN);
      expectSafe(
        input.isConnected && document.activeElement === input,
        'Ô đang gõ phải giữ tiêu điểm',
      );
    });
  });

  describe('T07-07: phản hồi về muộn', () => {
    it('đổi thế hệ khi đang lưu thì không báo, không ghi cache', async () => {
      const { state, release, session, gets, queryClient } = await setupDetail();
      typeText(NAME, DRAFT_NAME);
      state.write = 'hold';
      await save();
      session.bumpScopeGeneration();
      const before = readCache(queryClient);
      await release('heldWrite');
      expectSafe(!pageShows(SAVED), 'Không được báo đã lưu');
      expectSafe(readCache(queryClient) === before, 'Cache phải giữ nguyên');
      expect(gets().length).toBe(1);
    });

    it('rời trang rồi lệnh mới báo 404 thì không bị kéo về danh sách', async () => {
      const { state, router, reject } = await setupDetail();
      typeText(NAME, DRAFT_NAME);
      state.write = 'hold';
      await save();
      act(() => router().navigate('/tai-khoan'));
      await reject('heldWrite', apiError(404, 'NOT_FOUND'));
      expect(router().pathname).toBe('/tai-khoan');
    });

    it.each(['thành công', '404'])(
      'lệnh của mẫu A đang chờ, sang mẫu B rồi A trả %s: B không báo, không đổi nháp, không điều hướng',
      async (outcome) => {
        const other = makeTemplate({ id: 8, name: 'Mẫu B', sender: ['canh.bao.8@example.com'] });
        const { state, router, release, reject, queryClient, writes } = await setupDetail({
          templates: [makeTemplate(), other],
        });
        typeText(NAME, DRAFT_NAME);
        state.write = 'hold';
        await save();
        act(() => router().navigate('/mau-email/8'));
        await waitForSafe(
          () => isFormShown() && control(NAME).value === 'Mẫu B',
          'Phải mở được mẫu B',
        );
        typeText(NAME, 'Nháp của B');
        const readB = () => queryClient.getQueryData(['emailTemplates', 'detail', 5, 8]);
        const before = readB();
        if (outcome === '404') {
          await reject('heldWrite', apiError(404, 'NOT_FOUND'));
        } else {
          await release('heldWrite');
        }
        expect(router().pathname).toBe('/mau-email/8');
        expectSafe(!pageShows(SAVED), 'Mẫu B không được báo đã lưu');
        expect(control(NAME).value).toBe('Nháp của B');
        expect(enabled()).toEqual(DIRTY);
        // TanStack Query giữ nguyên tham chiếu khi tải lại ra cùng nội dung.
        expectSafe(before !== undefined && readB() === before, 'Cache của B phải giữ nguyên');
        expect(writes().length).toBe(1);
      },
    );
  });

  it('quy tắc nâng cao chỉ đọc, hiện đúng ba biểu thức dạng chữ', async () => {
    await setupDetail();
    for (const text of [
      '\\bMAUTHU\\b',
      '^(\\d{8})$',
      '(INC\\d+)',
      'Liên hệ quản trị hệ thống để đổi.',
    ]) {
      expectSafe(blockShows('email-template-advanced', text), 'Phải hiện đủ quy tắc nâng cao');
    }
    const controls = screen
      .queryByTestId('email-template-advanced')
      ?.querySelectorAll('input, textarea, button');
    expect(controls?.length).toBe(0);
  });
});
