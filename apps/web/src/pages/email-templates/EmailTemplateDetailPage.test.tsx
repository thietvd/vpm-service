import { act, fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  apiError,
  buttons,
  CLEAN,
  CONFLICT_TEXT,
  control,
  describedBy,
  DIRTY,
  DRAFT_NAME,
  enabled,
  errorOf,
  expectBody,
  HOURS,
  LOCKED,
  makeTemplate,
  NAME,
  pageButton,
  pageShows,
  press,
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
const version = () => screen.getByTestId('email-template-header').textContent ?? '';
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
    expect(gets()).toHaveLength(2);
    expect(enabled()).toEqual(CLEAN);
    expect(version()).toContain('Phiên bản4');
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
      expect(writes()).toHaveLength(0);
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
      expect(writes()).toHaveLength(0);
    });

    it('0 người gửi: dòng cuối vẫn xóa chữ được, lưu thì báo cần ít nhất một', async () => {
      const { writes } = await setupDetail({ templates: [makeTemplate({ sender: [SENDER_ONE] })] });
      expect(buttons('Xóa địa chỉ người gửi 1')[0]!.disabled).toBe(true);
      typeSender(1, '');
      await save();
      expect(screen.getByTestId('template-senders').textContent).toContain(
        'Cần ít nhất một địa chỉ người gửi.',
      );
      expect(writes()).toHaveLength(0);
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
      expect(writes()).toHaveLength(0);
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
      expect(writes()).toHaveLength(0);
    });
  });

  it('T07-04: 409 khi lưu thì giữ nháp, khóa ba nút, tải bản mới rồi mới sửa tiếp được', async () => {
    const { writes, editElsewhere } = await setupDetail();
    typeText(NAME, DRAFT_NAME);
    editElsewhere({ name: 'Tên người khác đặt' });
    await save();
    await waitForSafe(() => pageShows(CONFLICT_TEXT), 'Phải báo mẫu đã đổi');
    await settle();
    expect(control(NAME).value).toBe(DRAFT_NAME);
    expect(enabled()).toEqual(LOCKED);

    await press(pageButton, 'Tải bản mới');
    expect(control(NAME).value).toBe('Tên người khác đặt');
    expect(enabled()).toEqual(CLEAN);
    typeText(NAME, DRAFT_NAME);
    await save();
    await waitForSafe(() => pageShows(SAVED), 'Lưu lại phải được');
    expect(writes().map(({ body }) => body['base_version'])).toEqual([3, 4]);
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
      const group = () => screen.getByTestId('template-senders').textContent ?? '';
      expect(group()).toContain(text);
      expect((document.body.textContent ?? '').split(text)).toHaveLength(2);
      expect(control(NAME).value).toBe(DRAFT_NAME);
      expect(enabled()).toEqual(DIRTY);
      typeSender(1, 'canh.bao.9@example.com');
      expect(group()).not.toContain(text);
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
      expect(writes()).toHaveLength(1);
    });

    it('GET nền có bản mới: đang sửa thì giữ nháp, chưa sửa thì hiện bản mới', async () => {
      const { editElsewhere, refetch } = await setupDetail();
      editElsewhere({ name: 'Bản mới một' });
      await refetch();
      expect(control(NAME).value).toBe('Bản mới một');
      typeText(NAME, DRAFT_NAME);
      editElsewhere({ name: 'Bản mới hai' });
      await refetch();
      expect(control(NAME).value).toBe(DRAFT_NAME);
      expect(enabled()).toEqual(DIRTY);
    });

    it('bỏ thay đổi thì về bản đã lưu, 0 PUT', async () => {
      const { writes } = await setupDetail();
      typeText(NAME, DRAFT_NAME);
      await press(pageButton, 'Bỏ thay đổi');
      expect(control(NAME).value).toBe('Mẫu thử');
      expect(enabled()).toEqual(CLEAN);
      expect(writes()).toHaveLength(0);
    });

    it('GET nền bị từ chối 403 thì bỏ nháp, chỉ còn trang lỗi', async () => {
      const { state, refetch } = await setupDetail();
      typeText(NAME, DRAFT_NAME);
      state.get = apiError(403, 'FORBIDDEN');
      await refetch();
      expectSafe(!pageShows(DRAFT_NAME), 'Nháp phải mất');
      expect(buttons('Thử lại')).toHaveLength(1);
      expect(pageButton(SAVE)).toBeUndefined();
    });
  });

  describe('T07-07: phản hồi về muộn', () => {
    it('đổi thế hệ khi đang lưu thì không báo, không ghi cache', async () => {
      const { state, release, session, gets } = await setupDetail();
      typeText(NAME, DRAFT_NAME);
      state.write = 'hold';
      await save();
      session.bumpScopeGeneration();
      await release('heldWrite');
      expectSafe(!pageShows(SAVED), 'Không được báo đã lưu');
      expect(gets()).toHaveLength(1);
    });

    it('rời trang rồi lệnh mới báo 404 thì không bị kéo về danh sách', async () => {
      const { state, router } = await setupDetail();
      typeText(NAME, DRAFT_NAME);
      state.write = 'hold';
      await save();
      act(() => router().navigate('/tai-khoan'));
      await act(async () => {
        state.heldWrite.reject(apiError(404, 'NOT_FOUND'));
        await Promise.resolve();
      });
      await settle();
      expect(router().pathname).toBe('/tai-khoan');
    });
  });

  it('quy tắc nâng cao chỉ đọc, hiện đúng ba biểu thức dạng chữ', async () => {
    await setupDetail();
    const panel = screen.getByTestId('email-template-advanced');
    for (const text of [
      '\\bMAUTHU\\b',
      '^(\\d{8})$',
      '(INC\\d+)',
      'Liên hệ quản trị hệ thống để đổi.',
    ]) {
      expect(panel.textContent).toContain(text);
    }
    expect(panel.querySelectorAll('input, textarea, button')).toHaveLength(0);
  });
});
