import { act, fireEvent, renderHook, screen } from '@testing-library/react';
import type {
  EmailActionResultDto,
  EmailDetailDto,
  EquipmentListItemDto,
  Permission,
} from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  advanceClock,
  apiError,
  buttons,
  clickButton,
  DEVICES,
  EQUIPMENT,
  mailboxSession,
  makeManual,
  makeParsed,
  makeQueued,
  ME_ID,
  mockMailboxApi,
  NOT_HANDLED,
  pageShows,
  panelText,
  pick,
  refetchInBackground,
  renderMailbox,
  rowIds,
  settle,
  setupMailboxTests,
  waitForDetail,
  waitForRows,
  type CustomerHandler,
} from '../../../test/helpers/mailbox';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import { mailboxKeys } from '../../queries/mailbox';
import { useScopedWriteState } from '../../queries/scoped-write';

const PATH = '/hop-thu/301?tu=hang-doi';
const DETAIL = '/emails/301';
const DETAIL_KEY = mailboxKeys.detail(ME_ID, 301);
const SOURCE_KEY = mailboxKeys.source(ME_ID, 301);

const EDIT = 'Sửa gợi ý';
const RERUN = 'Chạy lại';
const IGNORE = 'Bỏ qua';
const SAVE = 'Lưu';
const LOAD_LATEST = 'Tải bản mới';
const RELOAD = 'Tải lại';
const REFERENCE = 'Mã sự cố';
const TIME = 'Giờ lỗi';
const PHONE = 'Điện thoại liên hệ';
const NOTE = 'Ghi chú';
const SEARCH = 'Mã cần tìm';
const LEFT_SCOPE = 'Thư này thuộc trạm khác nên không còn trong danh sách của bạn';
const CONFLICT = 'Dữ liệu này vừa được thay đổi ở nơi khác';

const EMPTY_BODY = {
  base_version: 3,
  equipment_id: null,
  reference_no: null,
  fault_start_time: null,
  fault_description: null,
  tower: null,
  contact_name: null,
  contact_phone: null,
};

// --- Đọc và thao tác trên màn ---

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const isDialogOpen = () => dialog() !== null;
const dialogShows = (text: string) => dialog()?.textContent?.includes(text) ?? false;
const nameOf = (button: Element) => button.getAttribute('aria-label') ?? button.textContent ?? '';
const dialogButton = (name: string) =>
  Array.from(dialog()?.querySelectorAll('button') ?? []).find((item) => nameOf(item) === name);
const actionButtons = () =>
  Array.from(screen.queryByTestId('email-actions')?.querySelectorAll('button') ?? []);
const actionNames = () => actionButtons().map(nameOf);
const enabledActions = () =>
  actionButtons()
    .filter((button) => !button.disabled)
    .map(nameOf);
/** Mọi ô, mọi nút còn bấm được trong hộp. */
const enabledInDialog = () =>
  Array.from(
    dialog()?.querySelectorAll<HTMLInputElement>('input, textarea, button, select') ?? [],
  ).filter((item) => !item.disabled).length;

function field(label: string): HTMLInputElement {
  const found = Array.from(
    dialog()?.querySelectorAll<HTMLInputElement>('input, textarea') ?? [],
  ).find((item) => item.labels?.[0]?.textContent === label);
  if (found === undefined) throw new Error('Không tìm thấy ô nhập cần kiểm');
  return found;
}
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const describedText = (element: Element) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

async function pressAction(name: string) {
  await waitForSafe(() => enabledActions().includes(name), 'Nút thao tác phải bấm được');
  fireEvent.click(actionButtons().find((button) => nameOf(button) === name)!);
}
async function openDialog(name: typeof EDIT | typeof IGNORE) {
  await pressAction(name);
  await waitForSafe(() => dialog() !== null, 'Hộp phải mở');
}
async function pressInDialog(name: string) {
  await waitForSafe(() => dialogButton(name)?.disabled === false, 'Nút trong hộp phải bấm được');
  fireEvent.click(dialogButton(name)!);
}

type Mode = 'serve' | 'hold' | Error;

/** Giữ, thả hoặc làm hỏng GET chi tiết và lệnh ghi của thư 301. */
function createGate() {
  const state = {
    get: 'serve' as Mode,
    /** Áp cho GET kể từ lúc nhận lệnh ghi. */
    getAfterWrite: null as Mode | null,
    write: 'serve' as Mode,
    /** Thay kết quả của lệnh ghi. */
    result: null as EmailActionResultDto | null,
    onWrite: () => {},
    heldGet: createDeferred<void>(),
    heldWrite: createDeferred<void>(),
  };
  const handler: CustomerHandler = ({ method, path }, serve) => {
    if (method === 'GET') {
      if (path !== DETAIL) return NOT_HANDLED;
      if (state.get instanceof Error) throw state.get;
      return state.get === 'hold' ? state.heldGet.promise.then(serve) : NOT_HANDLED;
    }
    if (!path.startsWith(DETAIL)) return NOT_HANDLED;
    if (state.getAfterWrite !== null) state.get = state.getAfterWrite;
    const { write } = state;
    const answer = () => {
      state.onWrite();
      return state.result ?? serve();
    };
    if (write instanceof Error) {
      state.onWrite();
      throw write;
    }
    return write === 'hold' ? state.heldWrite.promise.then(answer) : answer();
  };
  return { state, handler };
}

interface SetupOptions {
  email?: Partial<EmailDetailDto>;
  others?: EmailDetailDto[];
  devices?: EquipmentListItemDto[];
  permissions?: Permission[];
  path?: string;
}

async function setup({
  email = {},
  others = [],
  devices,
  permissions = ['email.handle', 'equipment.view'],
  path = PATH,
}: SetupOptions = {}) {
  const { state, handler } = createGate();
  const emails = [makeQueued(email), ...others];
  const api = mockMailboxApi({ emails, handler, ...(devices ? { devices } : {}) });
  const view = renderMailbox(path, { session: mailboxSession(permissions) });
  if (path === PATH) await waitForDetail();
  return {
    ...api,
    ...view,
    emails,
    state,
    /** Kết quả của lệnh ghi khi được thả. `null` là để máy chủ giả tự trả. */
    answerWith: (result: EmailActionResultDto | Error | null) => {
      if (result instanceof Error) {
        state.onWrite = () => {
          throw result;
        };
      } else {
        state.result = result;
      }
    },
    detailGets: () => api.gets(DETAIL).length,
    /** Bản mới của thư trên máy chủ, như người khác vừa xử lý. */
    changeOnServer: (patch: Partial<EmailDetailDto>) => {
      emails[0] = { ...emails[0]!, version: 4, ...patch };
    },
    refetch: async () => {
      act(() => refetchInBackground(view.queryClient, DETAIL_KEY));
      await settle();
    },
    release: async (which: 'heldGet' | 'heldWrite') => {
      await act(async () => {
        advanceClock();
        state[which].resolve();
        await Promise.resolve();
      });
      await settle();
    },
  };
}
type Page = Awaited<ReturnType<typeof setup>>;

interface Command {
  name: string;
  method: string;
  path: string;
  body: object;
  send: () => Promise<void>;
}
const COMMANDS: Command[] = [
  {
    name: EDIT,
    method: 'PUT',
    path: `${DETAIL}/manual`,
    body: { ...EMPTY_BODY, reference_no: 'INC9' },
    send: async () => {
      await openDialog(EDIT);
      type(REFERENCE, 'INC9');
      await pressInDialog(SAVE);
    },
  },
  {
    name: IGNORE,
    method: 'POST',
    path: `${DETAIL}/ignore`,
    body: { base_version: 3, note: 'Thư thử' },
    send: async () => {
      await openDialog(IGNORE);
      type(NOTE, 'Thư thử');
      await pressInDialog(IGNORE);
    },
  },
  {
    name: RERUN,
    method: 'POST',
    path: `${DETAIL}/reprocess`,
    body: {},
    send: () => pressAction(RERUN),
  },
];
const [EDIT_COMMAND, IGNORE_COMMAND, RERUN_COMMAND] = COMMANDS as [Command, Command, Command];
const WITH_DIALOG = [EDIT_COMMAND, IGNORE_COMMAND];

const expectWrites = (page: Page, expected: Pick<Command, 'method' | 'path' | 'body'>[]) =>
  expectSafeEqual(
    page.writes().map(({ method, path, body }) => ({ method, path, body })),
    expected.map(({ method, path, body }) => ({ method, path, body })),
    'Lệnh ghi phải đúng số lần, địa chỉ và thân',
  );

const SLOW = { timeout: 15_000 };

describe('EM-02: ba thao tác trên chi tiết thư', SLOW, () => {
  setupMailboxTests();

  it.each([
    [[], []],
    [['EDIT'], [EDIT]],
    [['REPROCESS'], [RERUN]],
    [['IGNORE'], [IGNORE]],
    [
      ['IGNORE', 'REPROCESS', 'EDIT', 'KHAC'],
      [EDIT, RERUN, IGNORE],
    ],
  ])('T06-08: allowed_actions %j thì đúng nút, đúng thứ tự', async (allowed, expected) => {
    await setup({ email: { allowed_actions: allowed } as Partial<EmailDetailDto> });
    expect(actionNames()).toEqual(expected);
  });

  it('T06-08: nút theo máy chủ, không theo trạng thái của thư', async () => {
    await setup({ email: { state: 'LOI', reason: null, allowed_actions: ['REPROCESS'] } });
    expect(actionNames()).toEqual([RERUN]);
  });

  it.each(COMMANDS)(
    'T06-07: $name thành công thì gửi đúng một lần, báo, đóng hộp, khóa tới khi tải lại xong',
    async (command) => {
      const page = await setup();
      page.state.getAfterWrite = 'hold';
      const before = page.detailGets();
      await command.send();
      await settle();
      expectWrites(page, [command]);
      expect(isDialogOpen()).toBe(false);
      expect(enabledActions()).toEqual([]);
      expect(page.detailGets()).toBe(before + 1);
      const text = {
        [EDIT]: 'Đã lưu bản sửa.',
        [IGNORE]: 'Đã bỏ qua thư.',
        [RERUN]: 'Vẫn cần xử lý tay. Lý do: Không tìm thấy máy.',
      }[command.name]!;
      expectSafe(pageShows(text), 'Phải báo kết quả');
      await page.release('heldGet');
      expect(enabledActions()).toEqual(command.name === IGNORE ? [] : [EDIT, RERUN, IGNORE]);
      expect(page.detailGets()).toBe(before + 1);
      expectSafe(
        (panelText('email-manual') !== null) === (command.name === EDIT) &&
          (panelText('email-ignored') !== null) === (command.name === IGNORE),
        'Trang phải theo bản mới',
      );
    },
  );

  it('ghi xong mà GET tải lại lỗi thì vẫn khóa, có nút tải lại', async () => {
    const page = await setup();
    page.state.getAfterWrite = apiError(500, 'INTERNAL_ERROR');
    await EDIT_COMMAND.send();
    await waitForSafe(() => buttons(RELOAD).length === 1, 'Phải có nút tải lại');
    expect(enabledActions()).toEqual([]);
    expectSafe(pageShows('Đã lưu bản sửa.'), 'Vẫn phải báo đã lưu');
    page.state.get = 'serve';
    await clickButton(RELOAD);
    await waitForSafe(() => enabledActions().length === 3, 'Tải lại xong thì mở khóa');
    expect(buttons(RELOAD).length).toBe(0);
    expectWrites(page, [EDIT_COMMAND]);
  });

  it.each([
    ['thành công', null],
    ['thư rời phạm vi', { email: null }],
    ['409', apiError(409, 'STALE_VERSION')],
  ] as const)(
    'T06-03: đổi phạm vi khi lệnh đang chờ rồi %s thì hộp và nháp của phiên mới giữ nguyên',
    async (_label, result) => {
      const page = await setup();
      page.state.write = 'hold';
      page.answerWith(result);
      await EDIT_COMMAND.send();
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      page.session.bumpScopeGeneration();
      act(() => page.session.update({ scopeSeq: 1 }));
      await waitForDetail();
      await waitForSafe(() => dialog() === null, 'Hộp của phiên cũ phải mất');
      await openDialog(EDIT);
      type(REFERENCE, 'INC-NHAP');
      await settle();
      const gets = page.requests.length;

      await page.release('heldWrite');
      expect(isDialogOpen()).toBe(true);
      expectSafe(field(REFERENCE).value === 'INC-NHAP', 'Nháp của phiên mới phải còn');
      expectSafe(
        !pageShows('Đã lưu') && !pageShows(CONFLICT) && page.router().pathname === '/hop-thu/301',
        'Không được báo và không được chuyển trang',
      );
      expect(dialogButton(SAVE)?.disabled).toBe(false);
      expect(page.requests.length).toBe(gets);
    },
  );

  it.each([
    ['thành công', null],
    ['thư rời phạm vi', { email: null }],
    ['409', apiError(409, 'STALE_VERSION')],
    ['404', apiError(404, 'NOT_FOUND')],
  ] as const)(
    'T06-03: phiên vừa đổi, màn chưa dựng lại, mà lệnh trả %s thì không báo, không đóng hộp, không chuyển trang',
    async (_label, result) => {
      const page = await setup();
      page.state.write = 'hold';
      page.answerWith(result);
      await EDIT_COMMAND.send();
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      page.session.bumpScopeGeneration();
      await page.release('heldWrite');
      expect(isDialogOpen()).toBe(true);
      expectSafe(field(REFERENCE).value === 'INC9', 'Nháp phải còn');
      expectSafe(
        !pageShows('Đã lưu') && !pageShows(CONFLICT) && page.router().pathname === '/hop-thu/301',
        'Không được báo và không được chuyển trang',
      );
    },
  );

  it('T06-04: bấm Chạy lại hai lần liền thì một POST', async () => {
    const page = await setup();
    page.state.write = 'hold';
    const rerun = actionButtons().find((button) => nameOf(button) === RERUN)!;
    act(() => {
      rerun.click();
      rerun.click();
    });
    await settle();
    expectWrites(page, [RERUN_COMMAND]);
    expect(rerun.hasAttribute('data-loading')).toBe(true);
    await page.release('heldWrite');
    expectWrites(page, [RERUN_COMMAND]);
  });

  it('T06-04: Chạy lại đang chờ thì cả ba nút khóa, bấm Bỏ qua không mở hộp', async () => {
    const page = await setup();
    page.state.write = 'hold';
    await RERUN_COMMAND.send();
    await settle();
    expect(actionNames()).toEqual([EDIT, RERUN, IGNORE]);
    expect(enabledActions()).toEqual([]);
    fireEvent.click(actionButtons()[2]!);
    await settle();
    expect(isDialogOpen()).toBe(false);
    await page.release('heldWrite');
    expectWrites(page, [RERUN_COMMAND]);
  });

  it('T06-05: 409 khi lưu gợi ý thì giữ nháp; tải bản mới thay nháp; lưu lại theo phiên bản mới', async () => {
    const page = await setup();
    page.state.getAfterWrite = 'hold';
    page.changeOnServer({ manual: makeManual({ reference_no: 'INC-MOI' }) });
    await EDIT_COMMAND.send();
    await waitForSafe(() => dialogShows(CONFLICT), 'Phải báo lệch phiên bản trong hộp');
    expectSafe(field(REFERENCE).value === 'INC9', 'Nháp phải còn');
    expect([dialogButton(SAVE)?.disabled, dialogButton(LOAD_LATEST)?.disabled]).toEqual([
      true,
      true,
    ]);
    expect(enabledActions()).toEqual([]);

    await page.release('heldGet');
    expectSafe(field(REFERENCE).value === 'INC9', 'Bản mới về thì nháp vẫn phải còn');
    expect(dialogButton(SAVE)?.disabled).toBe(true);
    await pressInDialog(LOAD_LATEST);
    expectSafe(field(REFERENCE).value === 'INC-MOI', 'Nháp phải theo bản mới');
    expectSafe(!dialogShows(CONFLICT), 'Cảnh báo phải mất');

    type(PHONE, '0900000001');
    await pressInDialog(SAVE);
    await waitForSafe(() => dialog() === null, 'Lưu lại phải được');
    expectWrites(page, [
      EDIT_COMMAND,
      {
        ...EDIT_COMMAND,
        body: {
          ...EMPTY_BODY,
          base_version: 4,
          reference_no: 'INC-MOI',
          contact_phone: '0900000001',
        },
      },
    ]);
  });

  it('409 khi bỏ qua thì tải bản mới giữ ghi chú, chỉ đổi phiên bản', async () => {
    const page = await setup();
    page.changeOnServer({ manual: makeManual({ reference_no: 'INC-MOI' }) });
    await IGNORE_COMMAND.send();
    await waitForSafe(() => dialogShows(CONFLICT), 'Phải báo lệch phiên bản trong hộp');
    expect(dialogButton(IGNORE)?.disabled).toBe(true);
    await pressInDialog(LOAD_LATEST);
    expectSafe(field(NOTE).value === 'Thư thử', 'Ghi chú phải còn');
    await pressInDialog(IGNORE);
    await waitForSafe(() => dialog() === null, 'Gửi lại phải được');
    expectWrites(page, [
      IGNORE_COMMAND,
      { ...IGNORE_COMMAND, body: { base_version: 4, note: 'Thư thử' } },
    ]);
  });

  it('409 rồi GET bản mới lỗi: vẫn khóa, tải lại được trong hộp, đóng hộp thì trang còn khóa', async () => {
    const page = await setup();
    page.state.getAfterWrite = apiError(500, 'INTERNAL_ERROR');
    page.changeOnServer({});
    await EDIT_COMMAND.send();
    await waitForSafe(() => dialogButton(RELOAD)?.disabled === false, 'Hộp phải có nút tải lại');
    expect(dialogButton(SAVE)?.disabled).toBe(true);
    await pressInDialog('Hủy');
    await waitForSafe(() => dialog() === null, 'Hộp phải đóng được');
    expect(enabledActions()).toEqual([]);
    page.state.get = 'serve';
    await clickButton(RELOAD);
    await waitForSafe(() => enabledActions().length === 3, 'Có bản mới thì mở khóa');
  });

  it.each(WITH_DIALOG)(
    'T06-21: 409 rồi bản mới không còn thao tác $name thì đóng hộp, báo, không ghi thêm',
    async (command) => {
      const page = await setup();
      page.changeOnServer({ state: 'BO_QUA', reason: 'TU_CHOI_THU_CONG', allowed_actions: [] });
      await command.send();
      await waitForSafe(() => dialogShows(CONFLICT), 'Phải báo lệch phiên bản trong hộp');
      await pressInDialog(LOAD_LATEST);
      await settle();
      expect(isDialogOpen()).toBe(false);
      expectSafe(pageShows('Thư này đã được người khác xử lý'), 'Phải báo trên trang');
      expectWrites(page, [command]);
      expect(actionNames()).toEqual([]);
    },
  );

  it.each([
    ['còn thấy thư', null],
    ['thư rời phạm vi', { email: null }],
    ['lỗi 422', apiError(422, 'EMAIL_STATE_NOT_ALLOWED')],
  ] as const)(
    'T06-06: thư A lưu chậm, đã chuyển sang thư B, kết quả A (%s) không đổi màn B',
    async (_label, result) => {
      const page = await setup({ others: [makeQueued({ id: 302, subject: 'Thư mẫu 302' })] });
      page.state.write = 'hold';
      page.answerWith(result);
      await RERUN_COMMAND.send();
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      act(() => page.router().navigate('/hop-thu/302'));
      await waitForSafe(() => pageShows('Thư mẫu 302'), 'Phải hiện thư B');
      await openDialog(EDIT);
      type(REFERENCE, 'INC-B');
      await settle();
      const getsOfB = page.gets('/emails/302').length;

      await page.release('heldWrite');
      expect(page.router().pathname).toBe('/hop-thu/302');
      expect(isDialogOpen()).toBe(true);
      expectSafe(field(REFERENCE).value === 'INC-B', 'Nháp của thư B phải còn');
      expect(dialogButton(SAVE)?.disabled).toBe(false);
      expectSafe(
        !['Vẫn cần xử lý tay.', 'Đã lưu', 'Thao tác này không dùng được'].some(pageShows),
        'Không được báo kết quả của thư A',
      );
      expect(page.gets('/emails/302').length - getsOfB).toBeLessThanOrEqual(1);
    },
  );

  it.each([
    ['400 ở một ô', apiError(400, 'VALIDATION_FAILED', { field: 'reference_no' }), REFERENCE],
    ['422 máy không dùng được', apiError(422, 'EMAIL_EQUIPMENT_INVALID'), null],
  ] as const)(
    'T06-07: lưu nhận %s thì lỗi ở đúng ô, nháp và hộp còn',
    async (_label, error, label) => {
      const page = await setup();
      page.state.write = error;
      await EDIT_COMMAND.send();
      const target = () =>
        label === null ? screen.getByTestId('email-equipment-picker') : field(label);
      const text = label === null ? 'Không dùng được thiết bị đã chọn' : 'Dữ liệu nhập chưa hợp lệ';
      await waitForSafe(
        () => dialog() !== null && describedText(target()).includes(text),
        'Lỗi phải ở đúng ô',
      );
      expectSafe(field(REFERENCE).value === 'INC9', 'Nháp phải còn');
      expect(dialogButton(SAVE)?.disabled).toBe(false);
      expectWrites(page, [EDIT_COMMAND]);
    },
  );

  it.each([
    ['429', apiError(429, 'RATE_LIMITED'), 'Bạn thao tác quá nhanh'],
    ['lỗi mạng', new TypeError('Failed to fetch'), ''],
  ] as const)(
    'T06-07: %s thì báo câu chung, giữ hộp và nháp, không tự gửi lại',
    async (_label, error, text) => {
      for (const command of WITH_DIALOG) {
        const page = await setup();
        page.state.write = error;
        await command.send();
        await waitForSafe(
          () => dialog()?.querySelector('[role="alert"]') != null && dialogShows(text),
          'Phải báo lỗi trong hộp',
        );
        await settle();
        const label = command === EDIT_COMMAND ? REFERENCE : NOTE;
        expectSafe(
          field(label).value === (command === EDIT_COMMAND ? 'INC9' : 'Thư thử'),
          'Nháp phải còn',
        );
        expectWrites(page, [command]);
        page.unmount();
      }
    },
  );

  it('T06-07: chạy lại nhận 503 thì báo câu của mã, tải lại ở nền, nút vẫn bấm được', async () => {
    const page = await setup();
    page.state.write = apiError(503, 'EMAIL_PROCESS_FAILED');
    page.state.getAfterWrite = 'hold';
    page.changeOnServer({ version: 3, last_error: 'EML_READ_FAILED' });
    const before = page.detailGets();
    await RERUN_COMMAND.send();
    await waitForSafe(
      () => pageShows('Chạy lại phân tích thư không thành công'),
      'Phải báo câu của mã',
    );
    await settle();
    expect(page.detailGets()).toBe(before + 1);
    expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
    await page.release('heldGet');
    expectSafe(
      panelText('email-processing')?.includes('Không mở được tệp thư gốc') === true,
      'Lỗi gần nhất phải theo bản mới',
    );

    page.state.getAfterWrite = apiError(500, 'INTERNAL_ERROR');
    await RERUN_COMMAND.send();
    await settle();
    expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
    expect(page.writes().length).toBe(2);
  });

  it('T06-07: chạy lại nhận 429 thì báo, nút vẫn bấm được, không tải lại', async () => {
    const page = await setup();
    page.state.write = apiError(429, 'RATE_LIMITED');
    const before = page.detailGets();
    await RERUN_COMMAND.send();
    await waitForSafe(() => pageShows('Bạn thao tác quá nhanh'), 'Phải báo câu chung');
    await settle();
    expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
    expect(page.detailGets()).toBe(before);
    expectWrites(page, [RERUN_COMMAND]);
  });

  it.each([
    ['DA_PHAN_TICH', null, 'Đã phân tích xong.'],
    ['HANG_DOI_TAY', 'NHIEU_THIET_BI', 'Vẫn cần xử lý tay. Lý do: Khớp nhiều máy.'],
    ['BO_QUA', 'RE_FW', 'Thư không còn thuộc nguồn theo dõi. Lý do: Thư trả lời hoặc chuyển tiếp.'],
    ['MOI', null, 'Chưa phân tích được, thử lại sau.'],
    ['TRUNG', null, 'Đã chạy lại, xem trạng thái mới của thư.'],
  ] as const)('T06-17: chạy lại trả %s thì báo đúng câu', async (state, reason, text) => {
    const page = await setup();
    page.state.result = { email: makeQueued({ state, reason, allowed_actions: [] }) };
    page.state.getAfterWrite = 'hold';
    await RERUN_COMMAND.send();
    await settle();
    const alerts = Array.from(
      document.querySelectorAll('[role="alert"], [role="status"]'),
      (item) => item.textContent,
    );
    expectSafeEqual(alerts, [text], 'Chỉ được báo đúng một câu');
  });

  it('T06-19: GET nền trả bản mới khi hộp sửa có nháp thì nháp giữ nguyên, lưu theo phiên bản lúc mở', async () => {
    const page = await setup();
    await openDialog(EDIT);
    type(REFERENCE, 'INC9');
    page.changeOnServer({
      manual: makeManual({ reference_no: 'INC-KHAC' }),
      allowed_actions: ['EDIT'],
    });
    await page.refetch();
    expect(actionNames()).toEqual([EDIT]);
    expectSafe(field(REFERENCE).value === 'INC9', 'Nháp phải nguyên vẹn');
    await pressInDialog(SAVE);
    await waitForSafe(() => dialogShows(CONFLICT), 'Lưu phải nhận lệch phiên bản');
    expectWrites(page, [EDIT_COMMAND]);
  });

  describe.each(['EMAIL_STATE_NOT_ALLOWED', 'EMAIL_TEMPLATE_OFF'])('T06-20: 422 %s', (code) => {
    it.each(COMMANDS)(
      '$name: đóng hộp, báo, khóa tới khi áp bản mới, theo allowed_actions mới',
      async (command) => {
        const page = await setup();
        page.state.write = apiError(422, code);
        page.state.getAfterWrite = 'hold';
        page.changeOnServer({ state: 'LOI', reason: null, allowed_actions: ['REPROCESS'] });
        const before = page.detailGets();
        await command.send();
        await settle();
        expect(isDialogOpen()).toBe(false);
        expect(document.querySelectorAll('[role="alert"]').length).toBe(1);
        expect(actionNames()).toEqual([EDIT, RERUN, IGNORE]);
        expect(enabledActions()).toEqual([]);
        await page.release('heldGet');
        expect(actionNames()).toEqual([RERUN]);
        expect(enabledActions()).toEqual([RERUN]);
        expect(page.detailGets()).toBe(before + 1);
        expectWrites(page, [command]);
      },
    );

    it('GET tải lại lỗi thì vẫn khóa và có nút tải lại, cả khi rời trang rồi quay lại', async () => {
      const page = await setup();
      page.state.write = apiError(422, code);
      page.state.getAfterWrite = apiError(500, 'INTERNAL_ERROR');
      await RERUN_COMMAND.send();
      await waitForSafe(() => buttons(RELOAD).length === 1, 'Phải có nút tải lại');
      expect(enabledActions()).toEqual([]);

      act(() => page.router().navigate('/tai-khoan'));
      await waitForSafe(() => panelText('email-header') === null, 'Phải rời trang');
      page.state.get = 'hold';
      act(() => page.router().navigate(-1));
      await waitForDetail();
      await settle();
      expect(actionNames()).toEqual([EDIT, RERUN, IGNORE]);
      expect(enabledActions()).toEqual([]);
      await page.release('heldGet');
      expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
      expectWrites(page, [RERUN_COMMAND]);
    });
  });

  it.each(COMMANDS.flatMap((command) => [true, false].map((open) => ({ ...command, open }))))(
    'T06-15: $name trả email null (khung thư gốc mở: $open) thì về hàng đợi, báo, không đọc lại thư',
    async (command) => {
      const page = await setup({ path: '/hang-doi-thu', others: [makeQueued({ id: 302 })] });
      await waitForRows([301, 302]);
      await clickButton('Xem chi tiết thư Thư mẫu 301');
      await waitForDetail();
      if (command.open) {
        await clickButton('Xem thư gốc');
        await waitForSafe(
          () => page.queryClient.getQueryData(SOURCE_KEY) !== undefined,
          'Thư gốc phải tải xong',
        );
      }
      page.state.result = { email: null };
      page.state.onWrite = () => {
        page.emails.splice(0, 1);
      };
      const queueGets = page.gets('/emails/queue').length;
      await command.send();
      await waitForRows([302]);
      await settle();
      expectWrites(page, [command]);
      const sentAt = page.requests.findIndex((item) => item.path === command.path);
      const reads = page.requests
        .slice(sentAt)
        .filter((item) => item.method === 'GET' && item.path.startsWith(DETAIL));
      expect(reads.length).toBe(0);
      expect(page.gets('/emails/queue').length).toBeGreaterThan(queueGets);
      expectSafe(
        page.queryClient.getQueryData(DETAIL_KEY) === undefined &&
          page.queryClient.getQueryData(SOURCE_KEY) === undefined,
        'Chi tiết và thư gốc phải ra khỏi cache',
      );
      const lock = renderHook(() => useScopedWriteState(ME_ID, 0, 'mailbox-email:301'));
      expect(lock.result.current.phase).toBe('idle');
      expect(page.router().pathname).toBe('/hang-doi-thu');
      expectSafe(pageShows(`Đã lưu. ${LEFT_SCOPE}.`), 'Phải báo ở danh sách');
      expectSafe(!pageShows('Không tìm thấy dữ liệu'), 'Không được báo không tìm thấy');

      // Câu báo chỉ đọc một lần.
      act(() => page.router().navigate('/tai-khoan'));
      await settle();
      act(() => page.router().navigate(-1));
      await waitForRows([302]);
      expectSafe(!pageShows(LEFT_SCOPE), 'Bấm Back không được hiện lại câu báo');
    },
  );

  it('T06-15: mở từ hộp thư thì về hộp thư và báo ở đó; đóng được câu báo', async () => {
    const page = await setup({ path: '/hop-thu', others: [makeQueued({ id: 302 })] });
    await waitForRows([301, 302]);
    await clickButton('Xem chi tiết thư Thư mẫu 301');
    await waitForDetail();
    page.state.result = { email: null };
    page.state.onWrite = () => {
      page.emails.splice(0, 1);
    };
    await RERUN_COMMAND.send();
    await waitForRows([302]);
    expect(page.router().pathname).toBe('/hop-thu');
    expectSafe(pageShows(LEFT_SCOPE), 'Phải báo ở hộp thư');
    await clickButton('Đóng');
    expectSafe(!pageShows(LEFT_SCOPE), 'Phải đóng được câu báo');
  });

  it.each(
    COMMANDS.flatMap((command) =>
      ([403, 404] as const).flatMap((status) =>
        [true, false].map((open) => ({ ...command, status, open })),
      ),
    ),
  )(
    'T06-16: $name nhận $status (khung thư gốc mở: $open) thì ẩn thư, đóng hộp, không đọc lại, danh sách tải lại',
    async (command) => {
      const page = await setup({ path: '/hang-doi-thu', others: [makeQueued({ id: 302 })] });
      await waitForRows([301, 302]);
      await clickButton('Xem chi tiết thư Thư mẫu 301');
      await waitForDetail();
      if (command.open) {
        await clickButton('Xem thư gốc');
        await settle();
      }
      page.state.write = apiError(
        command.status,
        command.status === 403 ? 'FORBIDDEN' : 'NOT_FOUND',
      );
      page.state.onWrite = () => {
        page.emails.splice(0, 1);
      };
      await command.send();
      await waitForSafe(() => buttons('Thử lại').length === 1, 'Phải hiện khối bị từ chối');
      await settle();
      expect(isDialogOpen()).toBe(false);
      expect(actionNames()).toEqual([]);
      expectSafe(
        panelText('email-header') === null && panelText('email-source') === null,
        'Không được còn nội dung thư',
      );
      const sentAt = page.requests.findIndex((item) => item.path === command.path);
      const readsAfter = () =>
        page.requests
          .slice(sentAt)
          .filter((item) => item.method === 'GET' && item.path.startsWith(DETAIL)).length;
      expect(readsAfter()).toBe(0);
      expectSafe(
        page.queryClient.getQueryData(DETAIL_KEY) === undefined &&
          page.queryClient.getQueryData(SOURCE_KEY) === undefined,
        'Chi tiết và thư gốc phải ra khỏi cache',
      );
      await clickButton('Về hàng đợi thư');
      await waitForRows([302]);
      expect(readsAfter()).toBe(0);
      expectWrites(page, [command]);
      expectSafe(!pageShows(LEFT_SCOPE), 'Không được báo đã lưu');
    },
  );

  it('bị từ chối vì lệnh ghi thì bấm Thử lại đọc lại thư', async () => {
    const page = await setup();
    page.state.write = apiError(403, 'FORBIDDEN');
    await RERUN_COMMAND.send();
    await waitForSafe(() => buttons('Thử lại').length === 1, 'Phải hiện khối bị từ chối');
    const before = page.detailGets();
    await clickButton('Thử lại');
    await waitForDetail();
    await settle();
    expect(page.detailGets()).toBe(before + 1);
    expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
  });

  it.each([403, 404])('GET chi tiết trả %i khi hộp đang mở thì hộp tự đóng', async (status) => {
    const page = await setup();
    await openDialog(EDIT);
    type(REFERENCE, 'INC9');
    page.state.get = apiError(status, 'NOT_FOUND');
    await page.refetch();
    expect(isDialogOpen()).toBe(false);
    expect(actionNames()).toEqual([]);
    expectSafe(!pageShows('Thư mẫu 301'), 'Nội dung thư phải ẩn');
    page.state.get = 'serve';
    await clickButton('Thử lại');
    await waitForDetail();
    expect(isDialogOpen()).toBe(false);
  });

  it.each(COMMANDS)(
    'T06-24: $name đang ghi thì mọi ô, mọi nút của hộp và ba nút trên trang đều khóa',
    async (command) => {
      const page = await setup({
        devices: Array.from({ length: 21 }, (_, index) => ({
          ...DEVICES[0]!,
          id: 500 + index,
          serial_no: `SN-${500 + index}`,
        })),
      });
      page.state.write = 'hold';
      if (command.name === EDIT) {
        await openDialog(EDIT);
        await waitForSafe(
          () => screen.queryAllByTestId(/^picker-row-/).length === 20,
          'Kết quả tìm máy phải hiện',
        );
        await pressInDialog('Chọn máy SN-501');
        await pressInDialog(SAVE);
      } else {
        await command.send();
      }
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      expect(enabledActions()).toEqual([]);
      expect(enabledInDialog()).toBe(0);
      expect(isDialogOpen()).toBe(command.name !== RERUN);
      if (dialog() !== null) {
        fireEvent.keyDown(dialog()!, { key: 'Escape' });
        await settle();
        expect(isDialogOpen()).toBe(true);
      }
      await page.release('heldWrite');
      expect(isDialogOpen()).toBe(false);
    },
  );
});

describe('EM-02: hộp sửa gợi ý', SLOW, () => {
  setupMailboxTests();

  const pickerRows = () =>
    screen
      .queryAllByTestId(/^picker-row-/)
      .map((row) => Number(row.getAttribute('data-testid')!.replace('picker-row-', '')));
  const waitForDevices = (ids: number[]) =>
    waitForSafe(() => pickerRows().join() === ids.join(), 'Kết quả tìm máy phải đúng');
  const searchDevice = (text: string) => {
    type(SEARCH, text);
    // `false`: hộp đã chặn Enter gửi cả biểu mẫu.
    expect(fireEvent.keyDown(field(SEARCH), { key: 'Enter' })).toBe(false);
  };
  const searchBy = (label: string) => fireEvent.click(field(label));
  const equipmentGets = (page: Page) => page.gets('/equipment').map(({ query }) => query);
  const FIRST = { customer_id: 20, page: 1, page_size: 20 };
  const picked = () => screen.queryByTestId('picked-equipment')?.textContent ?? '';

  it('mỗi ô hiện bản máy đọc; thư chưa đọc thì không có dòng đó', async () => {
    const page = await setup();
    await openDialog(EDIT);
    expectSafeEqual(
      [REFERENCE, TIME, 'Mô tả lỗi', 'Tháp', 'Tên liên hệ', PHONE].map((label) =>
        describedText(field(label)),
      ),
      [
        'Máy đọc: INC0000000001',
        'Máy đọc: 20/12/2026 09:15',
        'Máy đọc: Lỗi mẫu dòng một\nLỗi mẫu dòng hai',
        'Máy đọc: Trái',
        'Máy đọc: Liên Hệ Mẫu',
        'Máy đọc: 0900000001',
      ],
      'Mỗi ô phải có đúng bản máy đọc',
    );
    expectSafe(
      describedText(screen.getByTestId('email-equipment-picker')) === 'Máy đọc: 00900001',
      'Khối máy phải có mã máy đọc được',
    );
    page.unmount();
    const other = await setup({ email: { parsed: null } });
    await openDialog(EDIT);
    await settle();
    expectSafe(!dialogShows('Máy đọc:'), 'Chưa đọc thì không có dòng máy đọc');
    expect(equipmentGets(other)).toEqual([]);
  });

  it('T06-09: mở hộp tìm sẵn theo mã máy, đổi sang S/N thì gửi đúng một tham số, luôn có khách hàng', async () => {
    const page = await setup();
    await openDialog(EDIT);
    await waitForDevices([101]);
    searchBy('S/N');
    type(SEARCH, 'SN-010');
    await settle();
    expect(equipmentGets(page).length).toBe(1);
    searchDevice(' SN-010 ');
    await waitForDevices([101, 102, 103]);
    await settle();
    expectSafeEqual(
      equipmentGets(page),
      [
        { ...FIRST, terminal_no: '00900001' },
        { ...FIRST, serial_no: 'SN-010' },
      ],
      'Mỗi lần tìm phải đúng toàn bộ tham số',
    );

    await pressInDialog('Chọn máy SN-0103');
    expectSafe(
      picked() === 'Đang chọn: S/N SN-0103, mã máy —, trạm Trạm Cha',
      'Phải hiện đủ S/N, mã máy, trạm',
    );
    searchBy('Mã máy');
    searchDevice('00900002');
    await waitForDevices([102]);
    expectSafe(picked().includes('SN-0103'), 'Máy đang chọn phải còn dù không có trong kết quả');
    await pressInDialog(SAVE);
    await waitForSafe(() => dialog() === null, 'Phải lưu được');
    expectWrites(page, [{ ...EDIT_COMMAND, body: { ...EMPTY_BODY, equipment_id: 103 } }]);
  });

  it('T06-09: phản hồi của lần tìm cũ về muộn không ghi đè kết quả mới', async () => {
    const slow = createDeferred<void>();
    mockMailboxApi({
      emails: [makeQueued()],
      handler: ({ path, query }, serve) =>
        path === '/equipment' && query['terminal_no'] === '00900001'
          ? slow.promise.then(serve)
          : NOT_HANDLED,
    });
    renderMailbox(PATH, { session: mailboxSession(['email.handle', 'equipment.view']) });
    await waitForDetail();
    await openDialog(EDIT);
    searchDevice('00900002');
    await waitForDevices([102]);
    await act(async () => {
      slow.resolve();
      await slow.promise;
    });
    await settle();
    expect(pickerRows()).toEqual([102]);
  });

  it('T06-09: chuyển trang giữ nguyên lần tìm', async () => {
    const page = await setup({
      devices: Array.from({ length: 21 }, (_, index) => ({
        ...DEVICES[0]!,
        id: 500 + index,
        serial_no: `SN-${500 + index}`,
      })),
    });
    await openDialog(EDIT);
    await waitForSafe(() => pickerRows().length === 20, 'Trang 1 phải hiện');
    await pressInDialog('Trang 2');
    await waitForDevices([520]);
    expectSafeEqual(
      equipmentGets(page),
      [
        { ...FIRST, terminal_no: '00900001' },
        { ...FIRST, terminal_no: '00900001', page: 2 },
      ],
      'Chuyển trang phải giữ tham số tìm',
    );
  });

  it('T06-09: thư không có khách hàng thì không tìm máy', async () => {
    const page = await setup({ email: { customer: null } });
    await openDialog(EDIT);
    await settle();
    expect(field(SEARCH).disabled).toBe(true);
    expect(equipmentGets(page)).toEqual([]);
  });

  it.each([
    ['thiếu quyền xem thiết bị', false],
    ['GET thiết bị trả 403', true],
  ])('%s thì không tìm được, máy đã chọn được giữ khi lưu', async (_label, isRejected) => {
    const { state, handler } = createGate();
    const emails = [
      makeQueued({ manual: makeManual({ equipment: { ...EQUIPMENT, id: 9 } }), version: 3 }),
    ];
    const api = mockMailboxApi({
      emails,
      handler: (request, serve) => {
        if (request.path === '/equipment') throw apiError(403, 'FORBIDDEN');
        return handler(request, serve);
      },
    });
    state.write = 'serve';
    renderMailbox(PATH, {
      session: mailboxSession(isRejected ? ['email.handle', 'equipment.view'] : ['email.handle']),
    });
    await waitForDetail();
    await openDialog(EDIT);
    await waitForSafe(
      () => dialogShows('Máy đã chọn được giữ lại, cần quyền xem thiết bị để bỏ.'),
      'Phải nói rõ máy được giữ',
    );
    await settle();
    expect(api.gets('/equipment').length).toBe(isRejected ? 1 : 0);
    expectSafe(
      ['Tìm máy', 'Bỏ chọn máy'].every((name) => dialogButton(name) === undefined),
      'Không được có nút tìm hay bỏ chọn máy',
    );
    await pressInDialog('Dùng lại bản máy đọc');
    expectSafe(picked().includes('SN-0101'), 'Máy đang chọn phải còn');
    await pressInDialog(SAVE);
    await waitForSafe(() => api.writes().length === 1, 'Phải gửi lệnh lưu');
    expectSafeEqual(
      api.writes()[0]?.body,
      { ...EMPTY_BODY, equipment_id: 9 },
      'Phải gửi lại máy đang có',
    );
  });

  it('thiếu quyền và chưa có máy thì báo thiếu quyền', async () => {
    await setup({ permissions: ['email.handle'] });
    await openDialog(EDIT);
    expectSafe(dialogShows('Xem thiết bị'), 'Phải nêu quyền còn thiếu');
  });

  it('dùng lại bản máy đọc thì xóa hết ô và máy, lưu gửi toàn null', async () => {
    const page = await setup({
      email: {
        manual: makeManual({
          equipment: EQUIPMENT,
          reference_no: 'INC2',
          fault_start_time: '2026-12-21T09:00:45+07:00',
          fault_description: 'Lỗi mẫu',
          tower: 'RIGHT',
          contact_name: 'Liên Hệ Mẫu',
          contact_phone: '0900000001',
        }),
      },
    });
    await openDialog(EDIT);
    expectSafeEqual(
      [REFERENCE, TIME, 'Mô tả lỗi', 'Tháp', 'Tên liên hệ', PHONE].map(
        (label) => field(label).value,
      ),
      ['INC2', '2026-12-21T09:00', 'Lỗi mẫu', 'Phải', 'Liên Hệ Mẫu', '0900000001'],
      'Ô phải theo bản sửa đang có',
    );
    await pressInDialog('Dùng lại bản máy đọc');
    expectSafe(picked().startsWith('Chưa chọn máy'), 'Máy phải được bỏ');
    await pressInDialog(SAVE);
    await waitForSafe(() => dialog() === null, 'Phải lưu được');
    expectWrites(page, [{ ...EDIT_COMMAND, body: EMPTY_BODY }]);
  });

  it('sửa đủ các ô thì gửi đủ; bỏ riêng máy được', async () => {
    const page = await setup({ email: { manual: makeManual({ equipment: EQUIPMENT }) } });
    await openDialog(EDIT);
    await pressInDialog('Bỏ chọn máy');
    type(REFERENCE, 'INC9');
    type(TIME, '2026-12-21T09:00');
    type('Mô tả lỗi', 'Lỗi khác');
    await pick('Tháp', 'Phải');
    type('Tên liên hệ', 'Người Mẫu');
    type(PHONE, '0900000002');
    await pressInDialog(SAVE);
    await waitForSafe(() => dialog() === null, 'Phải lưu được');
    expectWrites(page, [
      {
        ...EDIT_COMMAND,
        body: {
          base_version: 3,
          equipment_id: null,
          reference_no: 'INC9',
          fault_start_time: '2026-12-21T09:00:00+07:00',
          fault_description: 'Lỗi khác',
          tower: 'RIGHT',
          contact_name: 'Người Mẫu',
          contact_phone: '0900000002',
        },
      },
    ]);
  });

  it('ô sai thì báo tại ô, 0 lệnh ghi; sửa ô thì lỗi mất', async () => {
    const page = await setup();
    await openDialog(EDIT);
    type(PHONE, '12345');
    await pressInDialog(SAVE);
    await waitForSafe(
      () => describedText(field(PHONE)).includes('Số điện thoại không hợp lệ'),
      'Lỗi phải ở ô điện thoại',
    );
    type(PHONE, '0900000001');
    expectSafe(!dialogShows('Số điện thoại không hợp lệ'), 'Sửa ô thì lỗi phải mất');
    expect(page.writes().length).toBe(0);
  });

  it('ngày gõ dở hoặc không có thật thì báo tại ô giờ, không gửi', async () => {
    const page = await setup({
      email: { manual: makeManual({ fault_start_time: '2026-12-21T09:00:00+07:00' }) },
    });
    await openDialog(EDIT);
    type(TIME, '');
    // Trình duyệt trả chuỗi trống kèm cờ này khi ngày trong ô chưa đủ hoặc không có thật.
    vi.spyOn(field(TIME), 'validity', 'get').mockReturnValue({ badInput: true } as ValidityState);
    await pressInDialog(SAVE);
    await waitForSafe(
      () => describedText(field(TIME)).includes('Giờ lỗi không hợp lệ'),
      'Lỗi phải ở ô giờ',
    );
    expect(page.writes().length).toBe(0);
  });

  it.each([
    ['  ', 'Nhập ghi chú trước khi bỏ qua thư.'],
    ['a'.repeat(501), 'Ghi chú dài tối đa 500 ký tự.'],
  ])('bỏ qua mà ghi chú không dùng được thì báo tại ô, không gửi (%#)', async (note, text) => {
    const page = await setup();
    await openDialog(IGNORE);
    expectSafe(dialogShows('Không hoàn tác được'), 'Phải cảnh báo trước');
    type(NOTE, note);
    await pressInDialog(IGNORE);
    await waitForSafe(() => describedText(field(NOTE)).includes(text), 'Lỗi phải ở ô ghi chú');
    expect(page.writes().length).toBe(0);
  });

  it.each([
    ['DANH_BA', 'Theo danh bạ'],
    ['EMAIL', 'Máy đọc'],
  ] as const)('liên hệ hệ thống chọn từ %s thì ghi rõ "%s"', async (source, prefix) => {
    await setup({
      email: {
        parsed: makeParsed({
          enrich: {
            equipment_id: 101,
            station_id: 1,
            branch_id: null,
            equipment_type: null,
            equipment_line: null,
            sla_level_id: null,
            contact: { source, name: 'Người Trực', phone: '0900000009' },
          },
        }),
      },
    });
    await openDialog(EDIT);
    expectSafeEqual(
      ['Tên liên hệ', PHONE, REFERENCE].map((label) => describedText(field(label))),
      [`${prefix}: Người Trực`, `${prefix}: 0900000009`, 'Máy đọc: INC0000000001'],
      'Chỉ hai ô liên hệ theo nguồn của liên hệ',
    );
  });

  it('kết quả đọc có liên hệ đã chọn thì hiện đúng liên hệ đó, bỏ qua dòng không có số', async () => {
    const line = (name: string, phone: string | null) => ({ raw: name, name, phone, email: null });
    await setup({
      email: {
        parsed: makeParsed({ contacts: [line('Dòng Một', null), line('Dòng Hai', '0900000002')] }),
      },
    });
    await openDialog(EDIT);
    expectSafe(
      describedText(field('Tên liên hệ')) === 'Máy đọc: Dòng Hai',
      'Phải lấy dòng đầu tiên có số điện thoại',
    );
  });

  it('danh sách máy mở lại sau khi quay về vẫn đúng, hộp đóng thì nháp mất', async () => {
    await setup();
    await openDialog(EDIT);
    type(REFERENCE, 'INC9');
    await pressInDialog('Hủy');
    await waitForSafe(() => dialog() === null, 'Hộp phải đóng');
    await openDialog(EDIT);
    expectSafe(field(REFERENCE).value === '', 'Nháp cũ không được còn');
    expect(rowIds()).toEqual([]);
  });
});
