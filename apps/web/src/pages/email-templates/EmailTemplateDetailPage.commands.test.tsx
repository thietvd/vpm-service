import { act, fireEvent } from '@testing-library/react';
import type { EmailTemplateDto } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  apiError,
  buttons,
  CHANGE_MODE,
  checkedMode,
  CLEAN,
  CONFLICT_TEXT,
  control,
  describedBy,
  dialogButton,
  dialogShows,
  dialogTitle,
  DISCARD_TITLE,
  DRAFT_NAME,
  enabled,
  expectBody,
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
  RERUN,
  RERUN_TITLE,
  settle,
  setupDetail,
  setupTemplateTests,
  typeText,
  type DetailOptions,
} from '../../../test/helpers/email-templates';
import { waitForSafe } from '../../../test/helpers/safe-dom';

const SAVE_MODE = 'Lưu chế độ';
const CONFIRM = 'Xác nhận chạy lại';
const SUGGESTION = 'Mẫu vừa được bật lại.';
const RANGE = { from: '2026-12-01', to: '2026-12-27' };

const inMode = (mode: string) => ({
  templates: [makeTemplate({ mode: mode as EmailTemplateDto['mode'] })],
});
const pickMode = (mode: string) => fireEvent.click(modeOption(mode));

async function openMode(options?: DetailOptions) {
  const view = await setupDetail(options);
  await openDialog(CHANGE_MODE, MODE_TITLE);
  return view;
}

async function openRerun(options?: DetailOptions) {
  const view = await setupDetail(options);
  await openDialog(RERUN, RERUN_TITLE);
  return view;
}

function fillRange({ from, to } = RANGE): void {
  typeText('Từ ngày', from);
  typeText('Đến ngày', to);
}

async function closeDialog(): Promise<void> {
  await press(dialogButton, 'Hủy');
  await waitForSafe(() => !isDialogOpen(), 'Hộp phải đóng');
}

/** Tới bước xác nhận và chờ nút xác nhận mở. */
async function reachConfirm(): Promise<void> {
  fillRange();
  await press(dialogButton, RERUN);
  await waitForSafe(() => dialogButton(CONFIRM)?.disabled === false, 'Nút xác nhận phải mở', {
    timeout: 3000,
  });
}

describe('EmailTemplateDetailPage: đổi chế độ (EM-04)', { timeout: 15_000 }, () => {
  setupTemplateTests();

  it.each([
    [CHANGE_MODE, MODE_TITLE],
    [RERUN, RERUN_TITLE],
  ])('hộp của nút "%s" có nút Hủy, bấm thì đóng hộp và 0 lệnh ghi', async (button, title) => {
    const { writes } = await setupDetail();
    await openDialog(button, title);
    await press(dialogButton, 'Hủy');
    await waitForSafe(() => !isDialogOpen(), 'Hộp phải đóng');
    expect(writes().length).toBe(0);
    expect(enabled()).toEqual(CLEAN);
  });

  it('chọn sẵn chế độ hiện tại, chưa đổi thì khóa nút lưu, HO_TRO và TU_DONG bị khóa', async () => {
    await openMode();
    expect(checkedMode()).toBe('CHAY_THU');
    expect(dialogButton(SAVE_MODE)!.disabled).toBe(true);
    expect(
      ['OFF', 'CHAY_THU', 'HO_TRO', 'TU_DONG'].map((mode) => modeOption(mode).disabled),
    ).toEqual([false, false, true, true]);
    expectSafe(
      dialogShows('Có khi quản lý ticket đi vào hoạt động.'),
      'Chế độ bị khóa phải nói lý do',
    );
    expectSafe(!dialogShows('Sau khi tắt'), 'Chưa chọn tắt thì không cảnh báo');
    pickMode('OFF');
    expect(dialogButton(SAVE_MODE)!.disabled).toBe(false);
    expectSafe(dialogShows('thư mới chỉ được lưu, chưa phân tích'), 'Chọn tắt phải cảnh báo');
  });

  it.each([
    ['HO_TRO', 'Chế độ hiện tại: Hỗ trợ', 'HO_TRO'],
    ['TU_DONG', 'Chế độ hiện tại: Tự động', 'TU_DONG'],
    ['MA_LA', 'Chế độ hiện tại: Không rõ', null],
  ])(
    'mẫu đang ở %s thì hiện đúng nhãn, vẫn chuyển về chế độ dùng được',
    async (mode, text, checked) => {
      const { writes } = await openMode(inMode(mode));
      expectSafe(dialogShows(text), 'Phải hiện chế độ hiện tại');
      expect(checkedMode()).toBe(checked);
      pickMode('OFF');
      await press(dialogButton, SAVE_MODE);
      await waitForSafe(() => writes().length === 1, 'Phải gửi một lệnh');
      expectBody(writes()[0], { base_version: 3, mode: 'OFF' }, 'Thân PUT phải đúng');
    },
  );

  it('T07-08: đổi chế độ xong thì đóng hộp, báo, tải lại mẫu và làm mới hộp thư', async () => {
    const { writes, queryClient } = await openMode();
    const mailKey = ['mailbox', 'detail', 5, 301];
    queryClient.setQueryData(mailKey, { seeded: true });
    pickMode('OFF');
    await press(dialogButton, SAVE_MODE);
    await waitForSafe(() => !isDialogOpen(), 'Hộp phải đóng');
    await settle();
    expect(writes().map(({ method, path }) => `${method} ${path}`)).toEqual([
      'PUT /emails/templates/7/mode',
    ]);
    expectBody(writes()[0], { base_version: 3, mode: 'OFF' }, 'Thân PUT phải đúng');
    expectSafe(pageShows('Đã đổi sang chế độ Tắt.'), 'Phải báo chế độ mới');
    expect(enabled()).toEqual(CLEAN);
    expect(queryClient.getQueryState(mailKey)?.isInvalidated).toBe(true);
  });

  it('T07-04: 409 khi đổi chế độ thì báo trong hộp, tải bản mới giữ hộp với chế độ mới nhất', async () => {
    const { writes, editElsewhere } = await openMode();
    editElsewhere({ name: 'Tên mới', mode: 'OFF' });
    pickMode('OFF');
    await press(dialogButton, SAVE_MODE);
    await waitForSafe(() => dialogShows(CONFLICT_TEXT), 'Hộp phải báo mẫu đã đổi');
    expect(dialogButton(SAVE_MODE)!.disabled).toBe(true);
    await press(dialogButton, 'Tải bản mới');
    expect(dialogTitle()).toBe(MODE_TITLE);
    expectSafe(!dialogShows(CONFLICT_TEXT), 'Tải xong thì hết báo');
    expectSafe(dialogShows('Chế độ hiện tại: Tắt'), 'Phải hiện chế độ mới nhất');
    expect(checkedMode()).toBe('OFF');
    pickMode('CHAY_THU');
    await press(dialogButton, SAVE_MODE);
    await waitForSafe(() => !isDialogOpen(), 'Lưu lại phải được');
    expect(writes().map(({ body }) => body['base_version'])).toEqual([3, 4]);
  });

  describe('T07-04: 409 khi đổi chế độ mà mẫu chưa tải lại được', () => {
    const conflict = async (reload: 'hold' | Error) => {
      const view = await openMode();
      view.editElsewhere({ name: 'Tên mới' });
      view.state.getAfterWrite = reload;
      pickMode('OFF');
      await press(dialogButton, SAVE_MODE);
      await waitForSafe(() => dialogShows(CONFLICT_TEXT), 'Hộp phải báo mẫu đã đổi');
      await settle();
      expect(dialogButton(SAVE_MODE)!.disabled).toBe(true);
      return view;
    };

    it('[Hồi quy] GET tải lại lỗi thì hộp vẫn khóa và có nút tải lại', async () => {
      const { state } = await conflict(apiError(500, 'INTERNAL_ERROR'));
      state.get = 'serve';
      await press(dialogButton, 'Tải lại');
      await press(dialogButton, 'Tải bản mới');
      expectSafe(!dialogShows(CONFLICT_TEXT), 'Tải xong thì hết báo');
      pickMode('OFF');
      expect(dialogButton(SAVE_MODE)!.disabled).toBe(false);
    });

    it('đóng hộp khi GET chưa về thì cả trang khóa, GET về mới mở theo bản mới', async () => {
      const { release, writes } = await conflict('hold');
      await closeDialog();
      expect(enabled()).toEqual(LOCKED);
      await release('heldGet');
      expect(enabled()).toEqual(CLEAN);
      expect(control(NAME).value).toBe('Tên mới');
      await openDialog(CHANGE_MODE, MODE_TITLE);
      expectSafe(!dialogShows(CONFLICT_TEXT), 'Đã có bản mới thì không báo xung đột');
      pickMode('OFF');
      await press(dialogButton, SAVE_MODE);
      await waitForSafe(() => !isDialogOpen(), 'Lưu lại phải được');
      expect(writes().map(({ body }) => body['base_version'])).toEqual([3, 4]);
    });
  });

  it.each([
    [422, 'EMAIL_MODE_NOT_AVAILABLE', 'Chế độ này chưa dùng được.'],
    [429, 'RATE_LIMITED', 'Bạn thao tác quá nhanh.'],
  ])('T07-05: %i %s hiện trong hộp, hộp và lựa chọn còn', async (status, code, text) => {
    const { state } = await openMode();
    state.write = apiError(status, code);
    pickMode('OFF');
    await press(dialogButton, SAVE_MODE);
    await waitForSafe(() => dialogShows(text), 'Hộp phải báo lỗi');
    expect(checkedMode()).toBe('OFF');
    expect(dialogButton(SAVE_MODE)!.disabled).toBe(false);
  });

  it('T07-05: 404 khi đổi chế độ thì về danh sách', async () => {
    const { state, router } = await openMode();
    state.write = apiError(404, 'NOT_FOUND');
    pickMode('OFF');
    await press(dialogButton, SAVE_MODE);
    await waitForSafe(() => router().pathname === '/mau-email', 'Phải về danh sách');
  });

  it('T07-07: đổi thế hệ khi đang đổi chế độ thì không báo gì', async () => {
    const { state, session, release, gets, queryClient } = await openMode();
    state.write = 'hold';
    pickMode('OFF');
    await press(dialogButton, SAVE_MODE);
    expect(enabled()).toEqual(LOCKED);
    session.bumpScopeGeneration();
    const before = readCache(queryClient);
    await release('heldWrite');
    expectSafe(!pageShows('Đã đổi sang chế độ'), 'Không được báo');
    expectSafe(readCache(queryClient) === before, 'Cache phải giữ nguyên');
    expect(gets().length).toBe(1);
  });

  describe('gợi ý chạy lại thư', () => {
    const turnOn = async () => {
      const view = await openMode(inMode('OFF'));
      pickMode('CHAY_THU');
      await press(dialogButton, SAVE_MODE);
      await waitForSafe(() => !isDialogOpen(), 'Hộp phải đóng');
      await settle();
      return view;
    };

    it('OFF sang CHAY_THU thì gợi ý, không tự mở hộp, nút gợi ý mở hộp chạy lại', async () => {
      await turnOn();
      expectSafe(pageShows(SUGGESTION), 'Phải gợi ý');
      await openDialog('Chọn ngày để chạy lại', RERUN_TITLE);
    });

    it('rời trang rồi quay lại thì không còn gợi ý', async () => {
      const { router } = await turnOn();
      act(() => router().navigate('/tai-khoan'));
      act(() => router().navigate('/mau-email/7'));
      await waitForSafe(() => pageButton(CHANGE_MODE)?.disabled === false, 'Phải mở lại chi tiết');
      expectSafe(!pageShows(SUGGESTION), 'Gợi ý phải mất');
    });

    it.each([
      ['chưa sửa gì', false],
      ['đang có nháp', true],
    ])('GET nền báo mẫu đã tắt lại thì hết gợi ý: %s', async (_name, hasDraft) => {
      const { editElsewhere, refetch } = await turnOn();
      if (hasDraft) typeText(NAME, DRAFT_NAME);
      expectSafe(pageShows(SUGGESTION), 'Đang chạy thử thì còn gợi ý');
      editElsewhere({ mode: 'OFF' });
      await refetch();
      expectSafe(!pageShows(SUGGESTION), 'Mẫu tắt thì không gợi ý chạy lại');
    });

    it('HO_TRO sang CHAY_THU thì không gợi ý', async () => {
      await openMode(inMode('HO_TRO'));
      pickMode('CHAY_THU');
      await press(dialogButton, SAVE_MODE);
      await waitForSafe(() => !isDialogOpen(), 'Hộp phải đóng');
      expectSafe(!pageShows(SUGGESTION), 'Mẫu không tắt thì không có thư nào bị sót');
    });
  });
});

describe('T07-06: có nháp chưa lưu thì hỏi trước (EM-04)', { timeout: 15_000 }, () => {
  setupTemplateTests();

  it.each([
    [CHANGE_MODE, MODE_TITLE],
    [RERUN, RERUN_TITLE],
  ])('bấm "%s": ở lại thì nháp còn, bỏ thì dựng bản đã lưu rồi mở hộp', async (button, title) => {
    const { writes } = await setupDetail();
    typeText(NAME, DRAFT_NAME);
    await openDialog(button, DISCARD_TITLE);
    await press(dialogButton, 'Ở lại');
    await waitForSafe(() => !isDialogOpen(), 'Hộp hỏi phải đóng');
    expect(control(NAME).value).toBe(DRAFT_NAME);

    await openDialog(button, DISCARD_TITLE);
    await press(dialogButton, 'Bỏ và tiếp tục');
    await waitForSafe(() => dialogTitle() === title, 'Phải mở hộp đã chọn');
    expect(control(NAME).value).toBe('Mẫu thử');
    expect(writes().length).toBe(0);
  });

  it('bỏ nháp khi GET nền đã có bản mới thì dùng bản mới', async () => {
    const { writes, editElsewhere, refetch } = await setupDetail();
    typeText(NAME, DRAFT_NAME);
    editElsewhere({ name: 'Bản mới' });
    await refetch();
    await openDialog(CHANGE_MODE, DISCARD_TITLE);
    await press(dialogButton, 'Bỏ và tiếp tục');
    await waitForSafe(() => dialogTitle() === MODE_TITLE, 'Phải mở hộp chế độ');
    expect(control(NAME).value).toBe('Bản mới');
    pickMode('OFF');
    await press(dialogButton, SAVE_MODE);
    await waitForSafe(() => !isDialogOpen(), 'Đổi chế độ phải được');
    expectBody(writes()[0], { base_version: 4, mode: 'OFF' }, 'Phải dùng phiên bản mới');
  });
});

describe('EmailTemplateDetailPage: chạy lại thư (EM-04)', { timeout: 15_000 }, () => {
  setupTemplateTests();

  it('T07-11: điền ngày rồi bấm thì mới tới bước xác nhận, xác nhận mới gửi', async () => {
    const { writes, gets } = await openRerun();
    fillRange();
    await press(dialogButton, RERUN);
    await settle();
    expect(writes().length).toBe(0);
    expectSafe(
      dialogShows('từ 01/12/2026 đến 27/12/2026') && dialogShows('sẽ xếp thêm việc trùng'),
      'Bước xác nhận phải nêu khoảng ngày và việc trùng',
    );
    await press(dialogButton, CONFIRM);
    await waitForSafe(() => !isDialogOpen(), 'Hộp phải đóng');
    await settle();
    expect(writes().map(({ method, path }) => `${method} ${path}`)).toEqual([
      'POST /emails/templates/7/reprocess',
    ]);
    expectBody(writes()[0], RANGE, 'Thân POST phải đúng');
    expectSafe(pageShows('Đã xếp 4 thư vào hàng chờ xử lý.'), 'Phải báo số thư');
    expect(gets().length).toBe(2);
    expect(enabled()).toEqual(CLEAN);
  });

  it('T07-11: bấm đúp ở bước chọn ngày không lọt qua bước xác nhận', async () => {
    const { writes } = await openRerun();
    fillRange();
    const submit = dialogButton(RERUN)!;
    fireEvent.click(submit);
    // Lần bấm thứ hai của cú bấm đúp rơi vào nút vừa thay chỗ.
    fireEvent.click(dialogButton(CONFIRM)!);
    fireEvent.submit(dialogButton(CONFIRM)!.form!);
    await settle();
    expect(writes().length).toBe(0);
  });

  it('T07-11: bấm liền hai lần nút xác nhận thì đúng một POST, đang gửi thì khóa mọi nút', async () => {
    const { writes, state, release } = await openRerun();
    await reachConfirm();
    state.write = 'hold';
    const confirm = dialogButton(CONFIRM)!;
    act(() => {
      confirm.click();
      confirm.click();
    });
    await settle();
    expect(writes().length).toBe(1);
    expect(
      Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).every(
        (button) => button.disabled,
      ),
    ).toBe(true);
    expect(enabled()).toEqual(LOCKED);
    await release('heldWrite');
    await waitForSafe(() => !isDialogOpen(), 'Hộp phải đóng');
    expect(writes().length).toBe(1);
  });

  it('quay lại sửa khoảng ngày thì giữ ngày đã điền, không gửi', async () => {
    const { writes } = await openRerun();
    await reachConfirm();
    await press(dialogButton, 'Sửa khoảng ngày');
    expect([control('Từ ngày').value, control('Đến ngày').value]).toEqual([RANGE.from, RANGE.to]);
    expectSafe(document.activeElement === control('Từ ngày'), 'Tiêu điểm phải về ô "từ ngày"');
    expect(writes().length).toBe(0);
  });

  it.each([
    ['ngược thứ tự', '2026-12-02', '2026-12-01', 'Đến ngày phải bằng hoặc sau Từ ngày.'],
    ['quá 366 ngày', '2025-12-26', '2026-12-27', 'Khoảng ngày dài tối đa 366 ngày.'],
  ])('ngày %s: lỗi ở ô "đến ngày", chưa sang bước xác nhận', async (_name, from, to, text) => {
    await openRerun();
    fillRange({ from, to });
    await press(dialogButton, RERUN);
    expect(describedBy('Đến ngày')).toContain(text);
    expect(describedBy('Từ ngày').trim()).toBe('');
    expect(dialogButton(CONFIRM) === undefined).toBe(true);
  });

  it('0 thư thì báo không có thư nào', async () => {
    await openRerun({ queued: 0 });
    await reachConfirm();
    await press(dialogButton, CONFIRM);
    await waitForSafe(
      () => pageShows('Không có thư nào trong khoảng ngày này'),
      'Phải báo không có thư',
    );
  });

  it('mẫu đang tắt thì hộp nói rõ và khóa nút gửi', async () => {
    await openRerun(inMode('OFF'));
    expectSafe(dialogShows('Mẫu đang tắt nên không chạy lại thư được.'), 'Phải nói lý do');
    expect(dialogButton(RERUN)!.disabled).toBe(true);
  });

  describe('T07-05: lỗi khi chạy lại hiện trong hộp, hộp còn', () => {
    const fail = async (status: number, code: string) => {
      const view = await openRerun();
      await reachConfirm();
      view.state.write = apiError(status, code);
      return view;
    };

    it('503 JOB_QUEUE_UNAVAILABLE có câu riêng, bấm lại được', async () => {
      const { state, writes } = await fail(503, 'JOB_QUEUE_UNAVAILABLE');
      await press(dialogButton, CONFIRM);
      await waitForSafe(
        () => dialogShows('Chưa gửi được việc cho tiến trình xử lý thư.'),
        'Phải hiện câu riêng',
      );
      expectSafe(!dialogShows('Bộ phận xử lý nền'), 'Không dùng câu chung');
      state.write = 'serve';
      await press(dialogButton, CONFIRM);
      await waitForSafe(() => !isDialogOpen(), 'Gửi lại phải được');
      expect(writes().length).toBe(2);
    });

    describe('EMAIL_TEMPLATE_OFF: chưa biết chế độ hiện hành thì chưa gửi lại được', () => {
      const OFF_TEXT = 'Mẫu email đang tắt';
      const failOff = async (reload: 'serve' | 'hold' | Error) => {
        const view = await fail(422, 'EMAIL_TEMPLATE_OFF');
        view.state.getAfterWrite = reload;
        return view;
      };
      const send = async () => {
        await press(dialogButton, CONFIRM);
        await waitForSafe(() => dialogShows(OFF_TEXT), 'Hộp phải báo mẫu tắt');
        await settle();
      };
      /** Bấm Enter trong hộp cũng không được lọt qua nút đang khóa. */
      const expectBlocked = async (name: string, writes: () => unknown[]) => {
        expectSafe(dialogButton(name)?.disabled === true, 'Phải khóa gửi');
        fireEvent.submit(dialogButton(name)!.form!);
        await settle();
        expect(writes().length).toBe(1);
      };

      it('GET tải lại đang chờ thì khóa, giữ câu lỗi; trả CHAY_THU thì gửi lại được', async () => {
        const { state, writes, gets, release } = await failOff('hold');
        await send();
        await expectBlocked(CONFIRM, writes);
        expectSafe(dialogShows(OFF_TEXT), 'Phải giữ câu lỗi');
        expect(gets().length).toBe(2);
        await release('heldGet');
        state.write = 'serve';
        state.getAfterWrite = null;
        await press(dialogButton, CONFIRM);
        await waitForSafe(() => !isDialogOpen(), 'Gửi lại phải được');
        expect(writes().length).toBe(2);
      });

      it('GET tải lại lỗi thì khóa, thử lại ngay trong hộp được', async () => {
        const { state, writes } = await failOff(apiError(500, 'INTERNAL_ERROR'));
        await send();
        await expectBlocked(CONFIRM, writes);
        state.get = 'serve';
        await press(dialogButton, 'Tải lại');
        await waitForSafe(() => dialogButton(CONFIRM)?.disabled === false, 'Tải được thì mở lại');
        expect(dialogButton('Tải lại') === undefined).toBe(true);
      });

      it('GET tải lại trả OFF thì vẫn khóa và báo mẫu đang tắt', async () => {
        const { editElsewhere, writes, gets } = await failOff('serve');
        editElsewhere({ mode: 'OFF' });
        await send();
        await expectBlocked(CONFIRM, writes);
        expectSafe(dialogShows(OFF_TEXT), 'Phải báo mẫu đang tắt');
        expect(gets().length).toBe(2);
      });

      it('đóng hộp khi GET chưa về thì cả trang khóa, 0 PUT; GET trả OFF thì mở theo bản mới, vẫn không gửi được', async () => {
        const { editElsewhere, writes, release } = await failOff('hold');
        editElsewhere({ name: 'Bản đã tắt', mode: 'OFF' });
        await send();
        expectSafe(dialogShows('Đang tải lại mẫu'), 'Hộp phải nói vì sao đang khóa');
        await closeDialog();
        expect(enabled()).toEqual(LOCKED);
        typeText(NAME, DRAFT_NAME);
        expect(control(NAME).value).toBe('Mẫu thử');
        await release('heldGet');
        expect(enabled()).toEqual(CLEAN);
        expect(control(NAME).value).toBe('Bản đã tắt');
        await openDialog(RERUN, RERUN_TITLE);
        await expectBlocked(RERUN, writes);
      });

      it('đóng hộp mà GET lỗi thì cả trang khóa, tải lại trên trang được thì gửi lại được', async () => {
        const { state, writes } = await failOff(apiError(500, 'INTERNAL_ERROR'));
        await send();
        expectSafe(dialogButton('Tải lại') !== undefined, 'Trong hộp phải có nút tải lại');
        await closeDialog();
        expect(enabled()).toEqual(LOCKED);
        expect(buttons('Tải lại').length).toBe(1);
        state.get = 'serve';
        state.getAfterWrite = null;
        state.write = 'serve';
        // Máy chủ trả bản giống hệt nên dữ liệu trong cache giữ nguyên tham chiếu.
        await press(pageButton, 'Tải lại');
        await settle();
        expect(enabled()).toEqual(CLEAN);
        expect(buttons('Tải lại').length).toBe(0);
        await openDialog(RERUN, RERUN_TITLE);
        await reachConfirm();
        await press(dialogButton, CONFIRM);
        await waitForSafe(() => !isDialogOpen(), 'Gửi lại phải được');
        expect(writes().length).toBe(2);
      });

      it('rời trang rồi quay lại khi GET chưa về thì vẫn khóa, GET về mới mở', async () => {
        const { router, release } = await failOff('hold');
        await send();
        act(() => router().navigate('/tai-khoan'));
        act(() => router().navigate('/mau-email/7'));
        await waitForSafe(isFormShown, 'Phải mở lại chi tiết');
        expect(enabled()).toEqual(LOCKED);
        await release('heldGet');
        expect(enabled()).toEqual(CLEAN);
      });

      it.each([
        [403, 'FORBIDDEN'],
        [404, 'NOT_FOUND'],
      ])(
        '[Hồi quy] GET tải lại trả %i thì chỉ còn trang lỗi, thử lại được thì mở',
        async (status, code) => {
          const { state, writes } = await failOff(apiError(status, code));
          await press(dialogButton, CONFIRM);
          await waitForSafe(() => !isFormShown() && !isDialogOpen(), 'Biểu mẫu và hộp phải mất');
          expect(buttons('Thử lại').length).toBe(1);
          state.get = 'serve';
          fireEvent.click(buttons('Thử lại')[0]!);
          await waitForSafe(isFormShown, 'Phải tải lại được');
          expect(enabled()).toEqual(CLEAN);
          expect(writes().length).toBe(1);
        },
      );
    });

    it('404 thì về danh sách', async () => {
      const { router } = await fail(404, 'NOT_FOUND');
      await press(dialogButton, CONFIRM);
      await waitForSafe(() => router().pathname === '/mau-email', 'Phải về danh sách');
    });
  });

  it('T07-07: đổi thế hệ khi đang gửi thì không báo số thư', async () => {
    const { state, session, release, gets, queryClient } = await openRerun();
    await reachConfirm();
    state.write = 'hold';
    await press(dialogButton, CONFIRM);
    session.bumpScopeGeneration();
    const before = readCache(queryClient);
    await release('heldWrite');
    expectSafe(!pageShows('vào hàng chờ xử lý'), 'Không được báo');
    expectSafe(readCache(queryClient) === before, 'Cache phải giữ nguyên');
    expect(gets().length).toBe(1);
  });
});
