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
import { makeHealth } from '../../../test/helpers/email-health';
import { mockMediaWidth } from '../../../test/helpers/media';
import {
  advanceClock,
  apiError,
  buttons,
  canonicalJson,
  clickButton,
  control,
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
  typeText,
  waitForDetail,
  waitForRows,
  type CustomerHandler,
} from '../../../test/helpers/mailbox';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import { equipmentKeys } from '../../queries/equipment';
import { markMailHidden } from '../../queries/mail-marks';
import { MAILBOX_LOCK_ID, mailboxKeys, useEmailHealth } from '../../queries/mailbox';
import { useScopedWriteState } from '../../queries/scoped-write';

const PATH = '/hop-thu/301?tu=hang-doi';
const DETAIL = '/emails/301';
const DETAIL_KEY = mailboxKeys.detail(ME_ID, 301);
const SOURCE_KEY = mailboxKeys.source(ME_ID, 301);

const EDIT = 'Sửa gợi ý';
const RERUN = 'Chạy lại';
const IGNORE = 'Bỏ qua';
const ALL_ACTIONS = [EDIT, RERUN, IGNORE];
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
const IGNORE_CONFLICT =
  'Thư này đã có bản mới hơn, nên chưa bỏ qua được. Tải bản mới để tiếp tục, ghi chú vẫn được giữ.';

const FORBIDDEN_TEXT = 'Bạn không có quyền thực hiện thao tác này.';
const NOT_FOUND_TEXT = 'Không tìm thấy dữ liệu yêu cầu.';
const SERVER_ERROR_TEXT = 'Máy chủ gặp sự cố. Vui lòng thử lại sau.';
/** Chữ của cả khối lỗi, gồm nút đi kèm. */
const withRetry = (text: string) => `${text}Thử lại`;
/** Câu báo khi lệnh thành công, theo tên nút. */
const DONE_TEXT: Record<string, string> = {
  [EDIT]: 'Đã lưu bản sửa.',
  [IGNORE]: 'Đã bỏ qua thư.',
  [RERUN]: 'Vẫn cần xử lý tay. Lý do: Không tìm thấy máy.',
};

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
const LIST_PATHS = ['/emails', '/emails/queue', '/emails/queue/alert'];

/** Giữ, thả hoặc làm hỏng GET chi tiết, danh sách, máy, thư khác và lệnh ghi của thư 301. */
function createGate() {
  const state = {
    get: 'serve' as Mode,
    list: 'serve' as Mode,
    devices: 'serve' as Mode,
    /** Chi tiết và thư gốc của mọi thư khác 301. */
    others: 'serve' as Mode,
    /** Áp cho GET kể từ lúc nhận lệnh ghi. */
    getAfterWrite: null as Mode | null,
    write: 'serve' as Mode,
    /** Thay kết quả của lệnh ghi. */
    result: null as EmailActionResultDto | null,
    onWrite: () => {},
    heldGet: createDeferred<void>(),
    heldList: createDeferred<void>(),
    heldDevices: createDeferred<void>(),
    heldOthers: createDeferred<void>(),
    heldWrite: createDeferred<void>(),
    /** GET số liệu giám sát luôn bị giữ tới khi ca thả. */
    heldHealth: createDeferred<ReturnType<typeof makeHealth>>(),
  };
  const handler: CustomerHandler = ({ method, path }, serve) => {
    const read = (mode: Mode, held: Promise<void>) => {
      if (mode instanceof Error) throw mode;
      return mode === 'hold' ? held.then(serve) : NOT_HANDLED;
    };
    if (method === 'GET') {
      if (path === DETAIL) return read(state.get, state.heldGet.promise);
      if (path === '/equipment') return read(state.devices, state.heldDevices.promise);
      if (path === '/emails/health') return state.heldHealth.promise;
      if (LIST_PATHS.includes(path)) return read(state.list, state.heldList.promise);
      if (/^\/emails\/\d/.test(path) && !path.startsWith(DETAIL)) {
        return read(state.others, state.heldOthers.promise);
      }
      return NOT_HANDLED;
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
  devices = [...DEVICES],
  permissions = ['email.handle', 'equipment.view'],
  path = PATH,
}: SetupOptions = {}) {
  const { state, handler } = createGate();
  const emails = [makeQueued(email), ...others];
  const api = mockMailboxApi({ emails, handler, devices });
  const view = renderMailbox(path, { session: mailboxSession(permissions) });
  if (path === PATH) await waitForDetail();
  return {
    ...api,
    ...view,
    emails,
    devices,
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
    /** Thả GET hoặc lệnh ghi đang giữ. Có `error` thì yêu cầu đó hỏng. */
    release: async (
      which: 'heldGet' | 'heldList' | 'heldDevices' | 'heldOthers' | 'heldWrite',
      error?: Error,
    ) => {
      await act(async () => {
        advanceClock();
        if (error === undefined) {
          state[which].resolve();
        } else {
          state[which].reject(error);
        }
        await Promise.resolve();
      });
      await settle();
    },
    /** Đi sang trang khác rồi trở lại thư 301, khi lệnh của lượt trước còn đang chờ. */
    reopen: async () => {
      act(() => view.router().navigate('/hop-thu/302'));
      await waitForSafe(() => pageShows('Thư mẫu 302'), 'Phải hiện thư B');
      act(() => view.router().navigate(PATH));
      await waitForDetail();
      await settle();
    },
  };
}
type Page = Awaited<ReturnType<typeof setup>>;

/** Còn khóa danh sách nào của hộp thư hay hàng đợi giữ thư này không. */
const isInListCache = ({ queryClient }: Page, id: number) =>
  queryClient
    .getQueryCache()
    .getAll()
    .some(
      ({ queryKey, state }) =>
        queryKey[0] === 'mailbox' &&
        (queryKey[1] === 'list' || queryKey[1] === 'queue') &&
        (state.data as { items: { id: number }[] } | undefined)?.items.some(
          (item) => item.id === id,
        ) === true,
    );
const isMailCached = ({ queryClient }: Page) =>
  [DETAIL_KEY, SOURCE_KEY].some((key) => queryClient.getQueryData(key) !== undefined);
const alertTexts = () =>
  Array.from(document.querySelectorAll('[role="alert"]'), (item) => item.textContent ?? '');
const hasAlert = (text: string) => alertTexts().some((item) => item.includes(text));
/** Mọi câu báo trên màn theo thứ tự, cả lỗi lẫn thành công. */
const noticeTexts = () =>
  Array.from(
    document.querySelectorAll('[role="alert"], [role="status"]'),
    (item) => item.textContent ?? '',
  );
const isDeviceCached = ({ queryClient }: Page) =>
  queryClient
    .getQueryCache()
    .getAll()
    .some(({ queryKey, state }) => queryKey[0] === 'equipment' && state.data !== undefined);
/** Lần tìm mà hộp sửa tự chạy khi mở: khách hàng của thư và mã máy đọc được. */
const SEARCH_KEY = equipmentKeys.listEquipment(ME_ID, {
  customer_id: 20,
  terminal_no: '00900001',
  page: 1,
  page_size: 20,
});
const isDeviceFound = ({ queryClient }: Page, id: number) =>
  queryClient
    .getQueryData<{ items: EquipmentListItemDto[] }>(SEARCH_KEY)
    ?.items.some((item) => item.id === id) === true;

/** Cùng khách hàng, cùng mã sự cố với thư 301. */
const MAIL_B = makeQueued({ id: 302, subject: 'Thư mẫu 302' });
/** Khác cả khách hàng lẫn mã sự cố. */
const MAIL_C = makeQueued({
  id: 303,
  subject: 'Thư mẫu 303',
  customer: { id: 21, name: 'Khách Khác' },
  reference_no: 'INC0000000003',
  parsed: makeParsed({ reference_no: 'INC0000000003' }),
});
const goTo = async (page: Page, path: string) => {
  act(() => page.router().navigate(path));
  await settle();
};
const openMail = (page: Page, id: number) => goTo(page, `/hop-thu/${id}`);
const isCached = (page: Page, id: number) =>
  [mailboxKeys.detail(ME_ID, id), mailboxKeys.source(ME_ID, id)].some(
    (key) => page.queryClient.getQueryData(key) !== undefined,
  );
const isShown = (id: number) =>
  pageShows(`Thư mẫu ${id}`) || panelText('email-source-content') !== null;
async function openSource() {
  await clickButton('Xem thư gốc');
  await waitForSafe(() => panelText('email-source-content') !== null, 'Thư gốc phải hiện');
}

/** GET của B đang giữ, rồi 500, rồi 404: lúc nào cũng không có nội dung cũ của B. */
async function expectNoOldB(page: Page) {
  expectSafe(!isShown(302) && !isCached(page, 302), 'Chưa xác minh lại thì không được hiện B');
  await page.release('heldOthers', apiError(500, 'INTERNAL_ERROR'));
  expectSafe(!isShown(302) && hasAlert(SERVER_ERROR_TEXT), 'GET hỏng thì chỉ có lỗi');
  expectSafe(!isCached(page, 302), 'GET hỏng thì bản cũ của B không được quay lại cache');
  page.state.others = apiError(404, 'NOT_FOUND');
  await clickButton('Thử lại');
  await settle();
  expectSafe(!isShown(302) && hasAlert(NOT_FOUND_TEXT), 'B rời phạm vi thì báo không tìm thấy');
  expectSafe(!isCached(page, 302), 'B rời phạm vi thì bản cũ không được quay lại cache');
}

/** Ba nút hiện đủ tên nhưng khóa: bấm vào không mở hộp, không gửi thêm lệnh ghi. */
async function expectAllLocked(page: Page) {
  const sent = page.writes().length;
  expect([actionNames(), enabledActions()]).toEqual([ALL_ACTIONS, []]);
  for (const button of actionButtons()) fireEvent.click(button);
  await settle();
  expect([isDialogOpen(), page.writes().length]).toEqual([false, sent]);
}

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
    'T06-07: $name thành công thì gửi đúng một lần, báo, bỏ bản cũ, đọc lại một lần rồi mới có nút',
    async (command) => {
      const page = await setup();
      page.state.getAfterWrite = 'hold';
      const before = page.detailGets();
      await command.send();
      await settle();
      expectWrites(page, [command]);
      expect([isDialogOpen(), actionNames()]).toEqual([false, []]);
      expectSafe(!pageShows('Thư mẫu 301') && !isMailCached(page), 'Bản cũ không được còn');
      expect(page.detailGets()).toBe(before + 1);
      expectSafeEqual(noticeTexts(), [DONE_TEXT[command.name]], 'Phải báo đúng một câu');
      await page.release('heldGet');
      expect(enabledActions()).toEqual(command.name === IGNORE ? [] : ALL_ACTIONS);
      expect([isDialogOpen(), page.detailGets()]).toEqual([false, before + 1]);
      expectSafeEqual(noticeTexts(), [DONE_TEXT[command.name]], 'Câu báo phải còn');
      expectSafe(
        (panelText('email-manual') !== null) === (command.name === EDIT) &&
          (panelText('email-ignored') !== null) === (command.name === IGNORE),
        'Trang phải theo bản mới',
      );
    },
  );

  it.each(COMMANDS)(
    '$name xong mà GET tải lại lỗi thì vẫn báo đã ghi, không có nút thao tác, thử lại được',
    async (command) => {
      const page = await setup();
      page.state.getAfterWrite = apiError(500, 'INTERNAL_ERROR');
      await command.send();
      await waitForSafe(() => buttons('Thử lại').length === 1, 'Phải có nút thử lại');
      const done = DONE_TEXT[command.name];
      expectSafeEqual(noticeTexts(), [done, withRetry(SERVER_ERROR_TEXT)], 'Phải đủ hai câu');
      expect([actionNames(), isDialogOpen()]).toEqual([[], false]);
      expectSafe(!pageShows('Thư mẫu 301'), 'Bản cũ không được hiện lại');
      page.state.get = 'serve';
      await clickButton('Thử lại');
      await waitForDetail();
      expect(enabledActions()).toEqual(command.name === IGNORE ? [] : ALL_ACTIONS);
      expectSafeEqual(noticeTexts(), [done], 'Chỉ còn câu báo của lệnh');
      expect(isDialogOpen()).toBe(false);
      expectWrites(page, [command]);
    },
  );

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
    await waitForSafe(() => hasAlert(IGNORE_CONFLICT), 'Phải báo đúng câu của hộp này');
    expectSafe(!dialogShows('sẽ bỏ phần bạn đang sửa'), 'Không được nói tải bản mới sẽ bỏ ghi chú');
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
      await waitForSafe(
        () => dialogShows(command === IGNORE_COMMAND ? IGNORE_CONFLICT : CONFLICT),
        'Phải báo lệch phiên bản trong hộp',
      );
      await pressInDialog(LOAD_LATEST);
      await settle();
      expect(isDialogOpen()).toBe(false);
      expectSafe(pageShows('Thư này đã được người khác xử lý'), 'Phải báo trên trang');
      expectWrites(page, [command]);
      expect(actionNames()).toEqual([]);
    },
  );

  it.each(
    COMMANDS.flatMap((command) =>
      [
        { label: '409', error: apiError(409, 'STALE_VERSION') },
        { label: '503', error: apiError(503, 'EMAIL_PROCESS_FAILED') },
        { label: 'đứt mạng', error: new TypeError('Failed to fetch') },
      ].map((item) => ({ ...command, ...item })),
    ),
  )(
    'T06-04, 06: $name của A đang chờ thì B, C và A mở lại đều khóa; nhận $label thì B dùng được ngay, 0 GET',
    async ({ error, ...command }) => {
      const page = await setup({ others: [MAIL_B, MAIL_C] });
      page.state.write = 'hold';
      page.answerWith(error);
      await command.send();
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      for (const id of [302, 303, 301, 302]) {
        await openMail(page, id);
        await expectAllLocked(page);
      }
      const before = page.requests.length;
      await page.release('heldWrite');
      expect(enabledActions()).toEqual(ALL_ACTIONS);
      expect([noticeTexts(), page.requests.length]).toEqual([[], before]);
      await openDialog(EDIT);
      expectWrites(page, [command]);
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
    ['lỗi mạng', new TypeError('Failed to fetch'), 'Không thể kết nối tới máy chủ'],
  ] as const)(
    'T06-07: %s thì báo câu chung, giữ hộp và nháp, không tự gửi lại',
    async (_label, error, text) => {
      for (const command of WITH_DIALOG) {
        const page = await setup();
        page.state.write = error;
        await command.send();
        await waitForSafe(() => hasAlert(text), 'Phải báo lỗi');
        expectSafe(dialogShows(text), 'Câu báo phải ở trong hộp');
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
    expectSafeEqual(noticeTexts(), [text], 'Chỉ được báo đúng một câu');
  });

  describe('Kết quả Chạy lại của thư đã bị từ chối hoặc ẩn (#323)', () => {
    const RERUN_DETAIL = 'Vẫn cần xử lý tay. Lý do: Khớp nhiều máy.';
    const RERUN_GENERIC = 'Đã chạy lại, xem trạng thái mới của thư.';
    const NOT_FOUND = withRetry(NOT_FOUND_TEXT);
    /** Từng mẩu của `state` và `reason`, để không lọt câu ghép kiểu khác. */
    const expectNoRerunDetail = () => {
      for (const text of ['Vẫn cần xử lý tay', 'Lý do: ', 'Khớp nhiều máy']) {
        expectSafe(!pageShows(text), 'Trang của thư đã ẩn không được hiện trạng thái hay lý do');
      }
    };
    /** Lệnh ghi thành công còn hủy lần lượt từng khóa rồi mới báo, nên phải chờ nhiều nhịp. */
    const flush = async () => {
      for (let i = 0; i < 200; i += 1) await Promise.resolve();
    };
    /** Chạy lại đang chờ, máy chủ sẽ trả trạng thái và lý do chưa từng có trên màn. */
    const setupRerun = async () => {
      const page = await setup();
      page.state.write = 'hold';
      page.answerWith({
        email: makeQueued({ version: 4, state: 'HANG_DOI_TAY', reason: 'NHIEU_THIET_BI' }),
      });
      await RERUN_COMMAND.send();
      await waitForSafe(() => page.writes().length === 1, 'Chạy lại phải đang chờ');
      page.state.get = 'hold';
      return page;
    };
    const deny = {
      'GET 404': async (page: Page) => {
        page.state.heldGet.reject(apiError(404, 'NOT_FOUND'));
        await flush();
      },
      'GET 403': async (page: Page) => {
        page.state.heldGet.reject(apiError(403, 'FORBIDDEN'));
        await flush();
      },
      'dấu ẩn': async () => {
        markMailHidden(ME_ID, 0, 301, apiError(404, 'NOT_FOUND'));
        await flush();
      },
    };
    const CAUSES = ['GET 404', 'dấu ẩn'] as const;

    it.each(CAUSES)('%s trước, 200 sau: chỉ báo một câu chung', async (cause) => {
      const page = await setupRerun();
      await page.refetch();
      await act(() => deny[cause](page));
      await settle();
      expectSafeEqual(noticeTexts(), [NOT_FOUND], 'Thư đã ẩn thì chỉ có lỗi của trang');
      await page.release('heldWrite');
      expectSafeEqual(noticeTexts(), [RERUN_GENERIC, NOT_FOUND], 'Phải báo đúng một câu chung');
      expectNoRerunDetail();
      expectWrites(page, [RERUN_COMMAND]);
    });

    it.each(CAUSES)('200 trước, %s sau: câu có chi tiết phải mất', async (cause) => {
      const page = await setupRerun();
      await page.release('heldWrite');
      expectSafeEqual(noticeTexts(), [RERUN_DETAIL], 'Thư còn được xem thì báo đủ chi tiết');
      await act(() => deny[cause](page));
      await settle();
      expectSafeEqual(noticeTexts(), [NOT_FOUND], 'Chỉ còn đúng một câu, là lỗi của trang');
      expectNoRerunDetail();
      expectWrites(page, [RERUN_COMMAND]);
    });

    it.each(CAUSES)('%s trước, 200 sau trong cùng một nhịp', async (cause) => {
      const page = await setupRerun();
      await page.refetch();
      await act(async () => {
        await deny[cause](page);
        page.state.heldWrite.resolve();
        await flush();
      });
      await settle();
      expectSafeEqual(noticeTexts(), [RERUN_GENERIC, NOT_FOUND], 'Phải báo đúng một câu chung');
      expectNoRerunDetail();
      expectWrites(page, [RERUN_COMMAND]);
    });

    it.each(CAUSES)('200 trước, %s sau trong cùng một nhịp', async (cause) => {
      const page = await setupRerun();
      await act(async () => {
        const before = page.detailGets();
        page.state.heldWrite.resolve();
        await flush();
        expect(page.detailGets()).toBe(before + 1);
        await deny[cause](page);
      });
      await settle();
      expectSafeEqual(noticeTexts(), [NOT_FOUND], 'Chỉ còn đúng một câu, là lỗi của trang');
      expectNoRerunDetail();
      expectWrites(page, [RERUN_COMMAND]);
    });

    it.each(CAUSES)('%s, 200, rồi bấm Thử lại: chi tiết không hiện lại', async (cause) => {
      const page = await setupRerun();
      await page.refetch();
      await act(() => deny[cause](page));
      await page.release('heldWrite');
      page.state.heldGet = createDeferred<void>();
      const before = page.detailGets();
      await clickButton('Thử lại');
      await settle();
      expect(page.detailGets()).toBe(before + 1);
      expectSafeEqual(noticeTexts(), [RERUN_GENERIC], 'GET còn chờ thì vẫn chỉ có câu chung');
      expectNoRerunDetail();
      await page.release('heldGet', apiError(404, 'NOT_FOUND'));
      expectSafeEqual(noticeTexts(), [NOT_FOUND], 'GET lại trả 404 thì chỉ có lỗi của trang');
      expectNoRerunDetail();
      expectWrites(page, [RERUN_COMMAND]);
    });

    /** Thư bị từ chối hoặc ẩn một lần, bấm Thử lại thì xem lại được, rồi mới gửi Chạy lại. */
    const setupRerunAfterDenial = async (cause: keyof typeof deny) => {
      const page = await setup();
      if (cause !== 'dấu ẩn') {
        page.state.get = 'hold';
        await page.refetch();
      }
      await act(() => deny[cause](page));
      await settle();
      expectSafe(!isShown(301), 'Lần từ chối đầu phải ẩn thư');
      page.state.heldGet = createDeferred<void>();
      page.state.get = 'serve';
      await clickButton('Thử lại');
      await waitForDetail();
      await settle();
      page.state.write = 'hold';
      page.answerWith({
        email: makeQueued({ version: 4, state: 'HANG_DOI_TAY', reason: 'NHIEU_THIET_BI' }),
      });
      await RERUN_COMMAND.send();
      await waitForSafe(() => page.writes().length === 1, 'Chạy lại phải đang chờ');
      page.state.get = 'hold';
      return page;
    };
    const ALL_CAUSES = ['GET 403', ...CAUSES] as const;

    it.each(ALL_CAUSES)(
      '%s lần hai, bấm Thử lại, rồi mới 200: vẫn không lộ chi tiết',
      async (cause) => {
        const page = await setupRerunAfterDenial(cause);
        await page.refetch();
        await act(() => deny[cause](page));
        await settle();
        if (cause !== 'dấu ẩn') page.state.heldGet = createDeferred<void>();
        await clickButton('Thử lại');
        await settle();
        await page.release('heldWrite');
        expectSafeEqual(noticeTexts(), [RERUN_GENERIC], 'Bị từ chối lần hai thì chỉ có câu chung');
        expectNoRerunDetail();
        expectWrites(page, [RERUN_COMMAND]);
      },
    );

    it.each(ALL_CAUSES)(
      '%s trước khi gửi, lúc chờ không bị từ chối: vẫn báo đủ chi tiết',
      async (cause) => {
        const page = await setupRerunAfterDenial(cause);
        await page.release('heldWrite');
        expectSafeEqual(noticeTexts(), [RERUN_DETAIL], 'Lệnh mới của thư đang xem phải báo đủ');
        expectWrites(page, [RERUN_COMMAND]);
      },
    );

    it.each(
      ALL_CAUSES.flatMap((cause) =>
        [404, 500].map((status) => ({
          cause,
          status,
          code: status === 404 ? 'NOT_FOUND' : 'INTERNAL_ERROR',
        })),
      ),
    )(
      '$cause, bấm Thử lại, rồi mới 200, GET lại lỗi $status: không lộ chi tiết',
      async ({ cause, status, code }) => {
        const page = await setupRerun();
        await page.refetch();
        await act(() => deny[cause](page));
        await settle();
        // Dấu ẩn không hủy GET đang chạy, nên bấm Thử lại dùng tiếp GET đó thay vì gửi thêm.
        const newGets = cause === 'dấu ẩn' ? 0 : 1;
        if (newGets === 1) page.state.heldGet = createDeferred<void>();
        const before = page.detailGets();
        await clickButton('Thử lại');
        await settle();
        expect(page.detailGets()).toBe(before + newGets);
        expectSafeEqual(noticeTexts(), [], 'Đang tải lại thì chưa có câu nào');
        await page.release('heldWrite');
        expectSafeEqual(
          noticeTexts(),
          [RERUN_GENERIC],
          'Chưa xác nhận lại quyền thì chỉ có câu chung',
        );
        expectNoRerunDetail();
        await page.release('heldGet', apiError(status, code));
        expectSafeEqual(
          noticeTexts(),
          status === 404
            ? [NOT_FOUND]
            : [RERUN_GENERIC, withRetry('Máy chủ gặp sự cố. Vui lòng thử lại sau.')],
          'Lỗi của GET mới chỉ thêm lỗi của trang, không đổi câu chung thành chi tiết',
        );
        expectNoRerunDetail();
        expectWrites(page, [RERUN_COMMAND]);
      },
    );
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

  describe.each([
    ['EMAIL_STATE_NOT_ALLOWED', 'Thao tác này không dùng được với trạng thái hiện tại của thư.'],
    ['EMAIL_TEMPLATE_OFF', 'Mẫu email đang tắt nên không thể chạy lại phân tích.'],
  ])('T06-20: 422 %s', (code, text) => {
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
        expectSafeEqual(alertTexts(), [text], 'Phải báo đúng câu của mã, đúng một lần');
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
      const lock = renderHook(() => useScopedWriteState(ME_ID, 0, MAILBOX_LOCK_ID));
      expect(lock.result.current.phase).toBe('idle');
      expect(page.router().pathname === '/hang-doi-thu').toBe(true);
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
    expect(page.router().pathname === '/hop-thu').toBe(true);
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
      expectSafe(
        hasAlert(command.status === 403 ? FORBIDDEN_TEXT : NOT_FOUND_TEXT),
        'Phải báo đúng câu của mã lỗi',
      );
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

  it.each([
    [403, 'FORBIDDEN', FORBIDDEN_TEXT],
    [404, 'NOT_FOUND', NOT_FOUND_TEXT],
  ])('GET chi tiết trả %i khi hộp đang mở thì hộp tự đóng', async (status, code, text) => {
    const page = await setup();
    await openDialog(EDIT);
    type(REFERENCE, 'INC9');
    page.state.get = apiError(status, code);
    await waitForSafe(() => isDeviceCached(page), 'Kết quả tìm máy phải có sẵn');
    await page.refetch();
    expect(isDialogOpen()).toBe(false);
    expectSafe(!isDeviceCached(page), 'Kết quả tìm máy phải ra khỏi cache');
    expectSafe(hasAlert(text), 'Phải báo đúng câu của mã lỗi');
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
      expect(actionNames()).toEqual([EDIT, RERUN, IGNORE]);
      expect(
        actionButtons()
          .filter((button) => button.hasAttribute('data-loading'))
          .map(nameOf),
      ).toEqual([command.name]);
      if (dialog() !== null) {
        fireEvent.keyDown(dialog()!, { key: 'Escape' });
        await settle();
        expect(isDialogOpen()).toBe(true);
      }
      await page.release('heldWrite');
      expect(isDialogOpen()).toBe(false);
    },
  );

  it.each(['trước khi gửi', 'trong khi gửi'])(
    'T06-24: GET máy lỗi %s thì hộp không còn nút nào bấm được, báo lỗi máy, không GET thêm',
    async (when) => {
      const page = await setup();
      const isEarly = when === 'trước khi gửi';
      page.state.devices = isEarly ? apiError(500, 'INTERNAL_ERROR') : 'hold';
      page.state.write = 'hold';
      await openDialog(EDIT);
      if (isEarly) {
        await waitForSafe(() => dialogButton('Thử lại') !== undefined, 'Phải có nút thử lại');
      }
      type(REFERENCE, 'INC9');
      await pressInDialog(SAVE);
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      if (!isEarly) await page.release('heldDevices', apiError(500, 'INTERNAL_ERROR'));
      expect(enabledInDialog()).toBe(0);
      expect(dialogButton('Thử lại')).toBe(undefined);
      expectSafe(dialogShows('Máy chủ gặp sự cố'), 'Phải báo lỗi tìm máy');
      expect(page.gets('/equipment').length).toBe(1);

      page.answerWith(apiError(429, 'RATE_LIMITED'));
      await page.release('heldWrite');
      page.state.devices = 'serve';
      await pressInDialog('Thử lại');
      await waitForSafe(() => screen.queryByTestId('picker-row-101') !== null, 'Máy phải hiện');
    },
  );
});

const HIDDEN_DATA = 'Bạn không còn xem được máy hoặc liên hệ của thư này nên hộp đã đóng.';
const OUT_OF_SCOPE = 'Thư này thuộc trạm khác nên bạn không còn xem được.';
const DENIED = [
  { label: 'email null', result: { email: null }, text: OUT_OF_SCOPE },
  { label: '403', result: apiError(403, 'FORBIDDEN'), text: FORBIDDEN_TEXT },
  { label: '404', result: apiError(404, 'NOT_FOUND'), text: NOT_FOUND_TEXT },
];

describe('EM-02: thư rời phạm vi không còn trong danh sách nào', SLOW, () => {
  setupMailboxTests();

  /** Mở thư từ danh sách, khi các khóa khác của danh sách cũng đang giữ thư đó. */
  async function openFrom(path: '/hang-doi-thu' | '/hop-thu') {
    const page = await setup({ path, others: [makeQueued({ id: 302 })] });
    await waitForRows([301, 302]);
    await settle();
    const copy = { items: [page.emails[0]!], total: 1 };
    for (const key of [
      mailboxKeys.queue(ME_ID, { handled: false, page: 1, page_size: 1 }, 1),
      mailboxKeys.queue(ME_ID, { handled: true, q: 'Thư', page: 2, page_size: 50 }, 1),
      mailboxKeys.list(ME_ID, { state: 'HANG_DOI_TAY', page: 1, page_size: 50 }),
    ]) {
      page.queryClient.setQueryData(key, copy);
    }
    await clickButton('Xem chi tiết thư Thư mẫu 301');
    await waitForDetail();
    page.state.onWrite = () => {
      page.emails.splice(0, 1);
    };
    return page;
  }

  /** Danh sách vừa hiện lại: đang tải, tải lỗi, rồi tải được, lúc nào cũng không có thư 301. */
  async function expectNoOldCopy(page: Page) {
    expect(rowIds()).toEqual([]);
    expectSafe(
      !isInListCache(page, 301) && !isMailCached(page),
      'Khi danh sách đang tải lại, cache không được còn thư đó',
    );
    await page.release('heldList', apiError(500, 'INTERNAL_ERROR'));
    expect(rowIds()).toEqual([]);
    page.state.list = 'serve';
    await clickButton('Thử lại');
    await waitForRows([302]);
    await settle();
    expectSafe(!isInListCache(page, 301), 'Cache không được có lại thư đó');
  }

  it.each(
    COMMANDS.flatMap((command) =>
      DENIED.map(({ label, result }) => ({ ...command, label, result })),
    ),
  )(
    'T06-15, 16: $name nhận $label, danh sách về muộn hoặc lỗi thì thư cũ không hiện lại',
    async (command) => {
      const page = await openFrom('/hang-doi-thu');
      if (command.result instanceof Error) {
        page.state.write = command.result;
      } else {
        page.state.result = command.result;
      }
      page.state.list = 'hold';
      const before = page.detailGets();
      await command.send();
      await settle();
      expectSafe(!isInListCache(page, 301), 'Biết mất quyền là danh sách phải ra khỏi cache');
      if (command.result instanceof Error) await clickButton('Về hàng đợi thư');
      await waitForSafe(() => page.router().pathname === '/hang-doi-thu', 'Phải về hàng đợi');
      await settle();
      await expectNoOldCopy(page);
      expect(page.detailGets()).toBe(before);
      await clickButton('Xem chi tiết thư Thư mẫu 301');
      await waitForSafe(() => panelText('email-header') !== null, 'Thư còn lại phải mở được');
      expect(page.router().pathname === '/hop-thu/302').toBe(true);
    },
  );

  it.each([
    ['/hang-doi-thu', 'Về hàng đợi thư', 403],
    ['/hop-thu', 'Về hộp thư', 404],
  ] as const)(
    'mở từ %s, GET chi tiết trả lỗi thì %s không hiện lại thư cũ (%i)',
    async (path, back, status) => {
      const page = await openFrom(path);
      page.emails.splice(0, 1);
      page.state.get = apiError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND');
      await page.refetch();
      expectSafe(!isInListCache(page, 301), 'Biết mất quyền là danh sách phải ra khỏi cache');
      page.state.list = 'hold';
      const before = page.detailGets();
      await clickButton(back);
      await waitForSafe(() => page.router().pathname === path, 'Phải về danh sách');
      await settle();
      await expectNoOldCopy(page);
      expect(page.detailGets()).toBe(before);
    },
  );

  it.each([
    ['chi tiết còn đang tải', 'hold'],
    ['chi tiết tải lỗi', apiError(500, 'INTERNAL_ERROR')],
  ] as const)(
    'P1: email null về khi đang đăng xuất, đăng xuất hỏng, %s thì thư cũ không hiện lại',
    async (_label, mode) => {
      const page = await openFrom('/hang-doi-thu');
      page.state.write = 'hold';
      page.answerWith({ email: null });
      await RERUN_COMMAND.send();
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      act(() => page.session.update({ isLoggingOut: true }));
      await page.release('heldWrite');
      expectSafe(
        !isMailCached(page) && !isInListCache(page, 301),
        'Đang đăng xuất thì cache cũng không được còn thư',
      );
      page.state.get = mode;
      page.state.list = 'hold';
      act(() => page.session.update({ isLoggingOut: false }));
      await settle();
      expectSafe(panelText('email-header') === null, 'Nội dung cũ không được hiện lại');
      expect(page.router().pathname === '/hop-thu/301').toBe(true);
      expectSafe(!pageShows(LEFT_SCOPE), 'Lượt đã bị gỡ thì không báo kết quả');
      await clickButton('Về hàng đợi thư');
      await waitForSafe(() => page.router().pathname === '/hang-doi-thu', 'Phải về hàng đợi');
      await settle();
      await expectNoOldCopy(page);
    },
  );

  it.each([
    ['hàng đợi không lọc', '/hang-doi-thu', '', 3],
    ['hàng đợi có lọc', '/hang-doi-thu', 'Thư', 3],
    ['hộp thư', '/hop-thu', '', 1],
  ] as const)(
    'P7: đang ở %s mà nhận kết quả thì mỗi khóa đang hiện chỉ GET một lần',
    async (_label, path, search, keys) => {
      for (const { result } of DENIED) {
        const page = await openFrom(path);
        page.state.write = 'hold';
        page.answerWith(result);
        await RERUN_COMMAND.send();
        await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
        await clickButton(path === '/hop-thu' ? 'Về hộp thư' : 'Về hàng đợi thư');
        await waitForRows([301, 302]);
        if (search !== '') {
          typeText('Tìm thư', search);
          fireEvent.submit(control('Tìm thư').form!);
        }
        await waitForRows([301, 302]);
        await settle();
        if (result instanceof Error) page.emails.splice(0, 1);
        const active = page.queryClient
          .getQueryCache()
          .findAll({ queryKey: ['mailbox'], type: 'active' });
        expect(active.length).toBe(keys);
        page.state.list = 'hold';
        const before = page.requests.length;
        await page.release('heldWrite');
        const sent = page.requests.slice(before).filter(({ method }) => method === 'GET');
        const expectedGets = active
          .map(({ queryKey }) =>
            queryKey[1] === 'queueAlert'
              ? canonicalJson(['/emails/queue/alert', {}])
              : canonicalJson([path === '/hop-thu' ? '/emails' : '/emails/queue', queryKey[3]]),
          )
          .sort();
        expectSafeEqual(
          sent.map((item) => canonicalJson([item.path, item.query])).sort(),
          expectedGets,
          'Mỗi khóa đang hiện phải GET đúng một lần, không GET gì khác',
        );
        expect(rowIds()).toEqual([]);
        await page.release('heldList');
        await waitForRows([302]);
        page.unmount();
      }
    },
  );

  it.each(DENIED)(
    'đã về hàng đợi mới nhận $label thì thư mất ngay khỏi danh sách đang hiện',
    async ({ result }) => {
      const page = await openFrom('/hang-doi-thu');
      page.state.write = 'hold';
      page.answerWith(result);
      await RERUN_COMMAND.send();
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      await clickButton('Về hàng đợi thư');
      await waitForRows([301, 302]);
      await settle();
      if (result instanceof Error) page.emails.splice(0, 1);
      page.state.list = 'hold';
      await page.release('heldWrite');
      await expectNoOldCopy(page);
      expect(page.router().pathname === '/hang-doi-thu').toBe(true);
      expectSafe(!pageShows(LEFT_SCOPE), 'Không được báo kết quả ở lượt mở khác');
    },
  );
});

describe('EM-02: bản mới che máy hoặc liên hệ khi hộp đang mở', SLOW, () => {
  setupMailboxTests();

  const ENRICH: NonNullable<NonNullable<EmailDetailDto['parsed']>['enrich']> = {
    equipment_id: 101,
    station_id: 1,
    branch_id: null,
    equipment_type: null,
    equipment_line: null,
    sla_level_id: null,
    contact: { source: 'DANH_BA', name: 'Người Trực', phone: '0900000009' },
  };
  const VISIBLE = {
    parsed: makeParsed({ contacts: [], enrich: ENRICH }),
    manual: makeManual({ equipment: EQUIPMENT, contact_name: 'Người Sửa Tay' }),
  };
  const HIDDEN_CASES = [
    {
      label: 'máy chọn tay bị che',
      patch: { ...VISIBLE, manual: makeManual({ equipment_hidden: true }) },
    },
    {
      label: 'thông tin tra theo máy bị bỏ',
      patch: { ...VISIBLE, parsed: makeParsed({ contacts: [], enrich: null }) },
    },
  ];
  const expectClosed = (page: Page) => {
    expect(isDialogOpen()).toBe(false);
    expectSafe(!isDeviceCached(page), 'Kết quả tìm máy phải ra khỏi cache');
  };
  const waitForDevice = () =>
    waitForSafe(() => screen.queryByTestId('picker-row-101') !== null, 'Máy phải hiện');

  it.each(HIDDEN_CASES)(
    '$label thì đóng hộp sửa, bỏ nháp, báo, xóa kết quả tìm máy',
    async ({ patch }) => {
      const page = await setup({ email: VISIBLE });
      await openDialog(EDIT);
      await waitForDevice();
      type(REFERENCE, 'INC9');
      page.changeOnServer(patch);
      await page.refetch();
      expectClosed(page);
      expectSafe(hasAlert(HIDDEN_DATA), 'Phải báo vì sao hộp đóng');
      expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
      await openDialog(EDIT);
      expectSafe(field(REFERENCE).value === '', 'Nháp cũ không được còn');
      expectSafe(!hasAlert(HIDDEN_DATA), 'Mở lại hộp thì hết báo');
      expect(page.writes().length).toBe(0);
    },
  );

  it.each(HIDDEN_CASES)(
    '$label khi đang xem thư gốc thì thư và thư gốc còn trên màn, chỉ đọc chi tiết một lần',
    async ({ patch }) => {
      const page = await setup({ email: VISIBLE });
      await openSource();
      page.changeOnServer(patch);
      const before = page.mailGets().length;
      await page.refetch();
      await settle();
      expectSafeEqual(
        page
          .mailGets()
          .slice(before)
          .map(({ path }) => path),
        [DETAIL],
        'Dọn cache không được làm chính thư đang xem đọc lại',
      );
      expectSafe(
        panelText('email-header') !== null && panelText('email-source-content') !== null,
        'Thư đang xem phải còn',
      );
      expect(enabledActions()).toEqual(ALL_ACTIONS);
    },
  );

  it.each(HIDDEN_CASES)('$label khi đang có 409 thì cũng đóng hộp và báo', async ({ patch }) => {
    const page = await setup({ email: VISIBLE });
    page.state.getAfterWrite = 'hold';
    page.changeOnServer(patch);
    await openDialog(EDIT);
    await waitForDevice();
    type(REFERENCE, 'INC9');
    await pressInDialog(SAVE);
    await waitForSafe(() => dialogShows(CONFLICT), 'Phải báo lệch phiên bản trong hộp');
    await page.release('heldGet');
    expectClosed(page);
    expectSafe(hasAlert(HIDDEN_DATA), 'Phải báo vì sao hộp đóng');
    expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
  });

  it.each([
    [
      '400',
      apiError(400, 'VALIDATION_FAILED', { field: 'reference_no' }),
      'Dữ liệu nhập chưa hợp lệ',
    ],
    ['409', apiError(409, 'STALE_VERSION'), 'Dữ liệu đã được người khác cập nhật'],
    ['500', apiError(500, 'INTERNAL_ERROR'), 'Máy chủ gặp sự cố'],
  ] as const)(
    'hộp đóng khi lệnh lưu đang chờ, lỗi %s về sau vẫn báo trên trang',
    async (_label, error, text) => {
      const page = await setup({ email: VISIBLE });
      page.state.write = 'hold';
      page.answerWith(error);
      await openDialog(EDIT);
      await waitForDevice();
      type(REFERENCE, 'INC9');
      await pressInDialog(SAVE);
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      page.changeOnServer(HIDDEN_CASES[0]!.patch);
      await page.refetch();
      expectClosed(page);
      expect(enabledActions()).toEqual([]);
      await page.release('heldWrite');
      expect(isDialogOpen()).toBe(false);
      expectSafe(hasAlert(text), 'Lỗi về sau phải báo trên trang');
      expect(page.writes().length).toBe(1);
    },
  );

  const OLD_DEVICE = 'SN-0101';
  const isDeviceShown = () => [OLD_DEVICE, 'Người Trực', 'Người Sửa Tay'].some(pageShows);
  /** Chưa có bản GET mới: màn chỉ có câu báo và khung tải hoặc lỗi, cache không còn thư. */
  const expectNoMail = (page: Page) => {
    expectSafe(
      panelText('email-header') === null && !isDeviceShown() && !isMailCached(page),
      'Chưa đọc lại được thì không được hiện bản nào của thư',
    );
    expect(actionNames()).toEqual([]);
  };
  const listCopies = (page: Page) =>
    page.queryClient
      .getQueryCache()
      .getAll()
      .filter(
        ({ queryKey, state }) =>
          ['list', 'queue'].includes(String(queryKey[1])) && state.data !== undefined,
      ).length;

  /** Thư còn thấy máy, mở từ danh sách, nên danh sách và số đếm trong cache cũng có máy đó. */
  async function openWithDevice(path: '/hang-doi-thu' | '/hop-thu') {
    const page = await setup({
      path,
      email: { ...VISIBLE, equipment: EQUIPMENT, equipment_from: 'MANUAL' },
    });
    if (path === '/hang-doi-thu') {
      await waitForSafe(() => screen.queryByTestId('queue-tab-handled') !== null, 'Phải có thẻ');
      fireEvent.click(screen.getByTestId('queue-tab-handled'));
    }
    await waitForRows([301]);
    await clickButton('Xem chi tiết thư Thư mẫu 301');
    await waitForDetail();
    await settle();
    expectSafe(isDeviceShown() && listCopies(page) > 0, 'Trang và danh sách phải đang có máy');
    return page;
  }
  /** Làm nóng kết quả tìm máy rồi đóng hộp. */
  async function searchAndClose() {
    await openDialog(EDIT);
    await waitForDevice();
    await pressInDialog('Hủy');
    await waitForSafe(() => dialog() === null, 'Hộp phải đóng');
  }
  /** Về danh sách khi GET còn giữ rồi hỏng: lúc nào cũng không thấy lại máy. */
  async function expectNoDeviceInList(page: Page, path: '/hang-doi-thu' | '/hop-thu') {
    page.state.list = 'hold';
    await clickButton(path === '/hop-thu' ? 'Về hộp thư' : 'Về hàng đợi thư');
    await waitForSafe(() => page.router().pathname === path, 'Phải về danh sách');
    await settle();
    expectSafe(!isDeviceShown() && rowIds().length === 0, 'Danh sách cũ không được hiện lại');
    await page.release('heldList', apiError(500, 'INTERNAL_ERROR'));
    expectSafe(!isDeviceShown() && rowIds().length === 0, 'Tải lỗi thì cũng không hiện bản cũ');
  }

  const HIDING = HIDDEN_CASES.flatMap(({ label, patch }) =>
    (['/hang-doi-thu', '/hop-thu'] as const).map((path) => ({
      label,
      path,
      // Máy hiệu lực đã đổi hoặc bị che, nên máy chủ không trả máy cũ nữa.
      patch: {
        ...patch,
        manual: patch.manual.equipment_hidden ? patch.manual : null,
        equipment: null,
        equipment_from: null,
      },
    })),
  );

  it.each(
    HIDING.flatMap((item) =>
      (['chưa mở hộp', 'hộp đang mở', 'hộp đã đóng', 'đang 409'] as const).map((modal) => ({
        ...item,
        modal,
      })),
    ),
  )(
    'P2: $label ở GET chi tiết khi $modal thì danh sách từ $path và kết quả tìm máy ra khỏi cache',
    async ({ path, patch, modal }) => {
      const page = await openWithDevice(path);
      if (modal === 'hộp đã đóng') await searchAndClose();
      if (modal === 'hộp đang mở' || modal === 'đang 409') {
        await openDialog(EDIT);
        await waitForDevice();
      }
      if (modal === 'đang 409') {
        page.state.getAfterWrite = 'hold';
        page.changeOnServer(patch);
        type(REFERENCE, 'INC9');
        await pressInDialog(SAVE);
        await waitForSafe(() => dialogShows(CONFLICT), 'Phải báo lệch phiên bản trong hộp');
        await page.release('heldGet');
      } else {
        page.changeOnServer(patch);
        await page.refetch();
      }
      expect(isDialogOpen()).toBe(false);
      expectSafe(!isDeviceShown(), 'Trang không được còn máy');
      expectSafe(!isDeviceCached(page), 'Kết quả tìm máy phải ra khỏi cache');
      expect(listCopies(page)).toBe(0);
      expect(hasAlert(HIDDEN_DATA)).toBe(modal === 'hộp đang mở' || modal === 'đang 409');
      await expectNoDeviceInList(page, path);
    },
  );

  it.each(
    HIDING.flatMap((item) =>
      (['chưa mở hộp', 'hộp đã đóng', 'lưu từ hộp', 'lưu lại sau 409'] as const).map((modal) => ({
        ...item,
        modal,
      })),
    ),
  )(
    'P2: $label ngay trong kết quả ghi, $modal, GET sau đó giữ rồi hỏng thì không còn máy ở đâu ($path)',
    async ({ path, patch, modal }) => {
      const page = await openWithDevice(path);
      if (modal === 'hộp đã đóng') await searchAndClose();
      if (modal === 'lưu từ hộp' || modal === 'lưu lại sau 409') {
        await openDialog(EDIT);
        await waitForDevice();
        type(REFERENCE, 'INC9');
      }
      if (modal === 'lưu lại sau 409') {
        page.changeOnServer({});
        await pressInDialog(SAVE);
        await pressInDialog(LOAD_LATEST);
      }
      page.answerWith({ email: { ...page.emails[0]!, version: 5, ...patch } });
      page.state.getAfterWrite = 'hold';
      if (modal === 'chưa mở hộp' || modal === 'hộp đã đóng') {
        await RERUN_COMMAND.send();
      } else {
        await pressInDialog(SAVE);
      }
      await settle();
      const expectGone = () => {
        expect(isDialogOpen()).toBe(false);
        expectNoMail(page);
        expectSafe(!isDeviceCached(page), 'Kết quả tìm máy phải ra khỏi cache');
        expect(listCopies(page)).toBe(0);
      };
      expectGone();
      page.state.get = apiError(500, 'INTERNAL_ERROR');
      await page.release('heldGet', apiError(500, 'INTERNAL_ERROR'));
      expectGone();
      expect(buttons('Thử lại').length).toBe(1);
      await expectNoDeviceInList(page, path);
    },
  );

  it('P2: kết quả ghi che máy về khi đã ở danh sách thì mở lại thư và hộp cũng không thấy bản cũ', async () => {
    const page = await openWithDevice('/hop-thu');
    await searchAndClose();
    page.state.write = 'hold';
    page.answerWith({ email: { ...page.emails[0]!, version: 5, ...HIDING[2]!.patch } });
    await RERUN_COMMAND.send();
    await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
    await clickButton('Về hộp thư');
    await waitForRows([301]);
    page.state.list = 'hold';
    await page.release('heldWrite');
    expectSafe(!isDeviceShown() && rowIds().length === 0, 'Danh sách đang hiện phải bỏ bản cũ');
    expectSafe(!isDeviceCached(page), 'Kết quả tìm máy phải ra khỏi cache');
    page.state.get = 'hold';
    act(() => page.router().navigate(PATH));
    await settle();
    expectNoMail(page);
    // Có GET mới hợp lệ thì mở được hộp, trong hộp cũng không có liên hệ và máy cũ.
    page.changeOnServer(HIDING[2]!.patch);
    page.devices.splice(0, 1);
    await page.release('heldGet');
    await openDialog(EDIT);
    await settle();
    expectSafe(!isDeviceShown(), 'Hộp mở lại không được thấy bản cũ');
  });

  it.each(HIDING.filter(({ path }) => path === '/hop-thu'))(
    'P12: GET đã trả bản che ($label), kết quả ghi đọc từ trước về sau thì không hiện lại bản cũ',
    async ({ patch }) => {
      const page = await openWithDevice('/hop-thu');
      page.state.write = 'hold';
      page.answerWith({ email: { ...page.emails[0]!, version: 5 } });
      await RERUN_COMMAND.send();
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      page.changeOnServer(patch);
      await page.refetch();
      expectSafe(!isDeviceShown(), 'GET đã che thì trang không được còn máy');
      page.state.get = 'hold';
      await page.release('heldWrite');
      expectNoMail(page);
      await page.release('heldGet', apiError(500, 'INTERNAL_ERROR'));
      expectNoMail(page);
    },
  );

  it.each(HIDING.filter(({ path }) => path === '/hop-thu'))(
    'P12: GET giữa chừng còn thấy máy, kết quả ghi mới che ($label) thì bỏ bản cũ ngay',
    async ({ patch }) => {
      const page = await openWithDevice('/hop-thu');
      page.state.write = 'hold';
      page.answerWith({ email: { ...page.emails[0]!, version: 5, ...patch } });
      await RERUN_COMMAND.send();
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      page.changeOnServer({ last_error: 'EML_READ_FAILED' });
      await page.refetch();
      expectSafe(isDeviceShown(), 'GET giữa chừng vẫn thấy máy');
      page.state.get = 'hold';
      await page.release('heldWrite');
      expectNoMail(page);
      await page.release('heldGet', apiError(500, 'INTERNAL_ERROR'));
      expectNoMail(page);
    },
  );

  const S = 'INC0000000002';
  const IN_S = { reference_no: S, parsed: makeParsed({ reference_no: S }) };
  const HAS_X = { manual: makeManual({ equipment: EQUIPMENT }) };
  const HIDES = { manual: makeManual({ equipment_hidden: true }) };
  interface Chain {
    label: string;
    a: Partial<EmailDetailDto>;
    /** Bản của A mà lượt mở lại đọc được khi lệnh còn chờ, và chữ chỉ bản đó mới có. */
    meanwhile?: { patch: Partial<EmailDetailDto>; text: string };
    /** Phần khác của A trong kết quả ghi, `null` là thư rời phạm vi. */
    result: Partial<EmailDetailDto> | null;
    b: Partial<EmailDetailDto>;
    /** Bản mới của B sau kết quả, và máy phải gửi khi lưu theo bản đó. */
    newB: Partial<EmailDetailDto>;
    device: { id: number; serial: string } | null;
    /** Máy X (101) có còn trong kết quả tìm mới không. */
    isXGone: boolean;
    /** A không có nút Sửa gợi ý nên không tìm máy từ A được: dựng sẵn kết quả tìm khi đã đứng ở B. */
    isSearchSeeded?: boolean;
    permissions?: Permission[];
  }
  const X = { id: 101, serial: 'SN-0101' };
  /** Thư đã khớp máy Y, nên máy chọn tay X không còn quyết định ai thấy thư. */
  const MATCHED_Y: Partial<EmailDetailDto> = {
    state: 'DA_PHAN_TICH',
    reason: null,
    equipment: {
      ...EQUIPMENT,
      id: 102,
      serial_no: 'SN-0102',
      terminal_no: '00900002',
      station: { id: 2, name: 'Trạm Kia' },
    },
    equipment_from: 'MAIL',
    allowed_actions: ['REPROCESS'],
  };
  const CHAINS: Chain[] = [
    ...[
      { label: 'P16: A đổi sang mã của B rồi rời phạm vi', result: null },
      { label: 'P16: A đổi sang mã của B, còn thấy', result: { version: 4, ...IN_S } },
    ].map((item) => ({
      ...item,
      a: {},
      meanwhile: { patch: IN_S, text: S },
      b: { ...IN_S, equipment: EQUIPMENT },
      newB: {
        ...IN_S,
        manual: makeManual({ equipment: { ...EQUIPMENT, id: 102, serial_no: 'SN-0102' } }),
      },
      device: { id: 102, serial: 'SN-0102' },
      isXGone: true,
    })),
    ...['có', 'không có'].map((has): Chain => ({
      label: `P17: máy của A đổi từ X sang Y rồi bị che, B vẫn giữ X, ${has} equipment.view`,
      a: HAS_X,
      result: { version: 5, state: 'DA_PHAN_TICH', ...HIDES },
      b: HAS_X,
      newB: {},
      device: X,
      isXGone: false,
      permissions: has === 'có' ? ['email.handle', 'equipment.view'] : ['email.handle'],
    })),
    {
      label: 'P18: A che X, GET giữa chừng thấy X, kết quả ghi lại che X',
      a: { ...MATCHED_Y, ...HIDES },
      // X đổi trạm chứ thư không đổi, nên phiên bản giữ nguyên. Chỉ X ở trạm này.
      meanwhile: { patch: { version: 3, ...HAS_X }, text: EQUIPMENT.station.name },
      result: { version: 5, ...HIDES },
      b: {},
      newB: {},
      device: null,
      isXGone: true,
      isSearchSeeded: true,
    },
  ];

  it.each(CHAINS)(
    '$label: B không mở được hộp, bản cũ mất hết, đọc lại rồi lưu đúng máy',
    async ({ a, meanwhile, result, b, newB, device, isXGone, isSearchSeeded, permissions }) => {
      const page = await setup({
        email: a,
        others: [{ ...MAIL_B, ...b }],
        ...(permissions !== undefined ? { permissions } : {}),
      });
      const canSearch = permissions?.includes('equipment.view') ?? true;
      if (canSearch && !isSearchSeeded) await searchAndClose();
      expectSafe(
        meanwhile === undefined || !pageShows(meanwhile.text),
        'Bản đầu của A chưa được có phần chỉ bản giữa chừng mới có',
      );
      page.state.write = 'hold';
      page.answerWith({ email: result === null ? null : { ...page.emails[0]!, ...result } });
      await RERUN_COMMAND.send();
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      await openMail(page, 302);
      if (meanwhile !== undefined) {
        page.changeOnServer(meanwhile.patch);
        await openMail(page, 301);
        expectSafe(pageShows(meanwhile.text), 'Lượt mở lại phải đọc được bản giữa chừng');
        await openMail(page, 302);
      }
      await openSource();
      await expectAllLocked(page);

      if (isSearchSeeded) {
        const seen = page.queryClient.getQueryData<EmailDetailDto>(DETAIL_KEY);
        expectSafe(seen?.manual?.equipment?.id === X.id, 'Bản của A trong cache phải thấy X');
        // Mở A lúc máy còn bị che đã dọn kết quả tìm, nên chỉ dựng được từ đây.
        page.queryClient.setQueryData(SEARCH_KEY, { items: [DEVICES[0]!], total: 1 });
      }
      expectSafe(
        isDeviceFound(page, X.id) === canSearch,
        'Ngay trước khi có kết quả ghi, kết quả tìm máy phải còn X',
      );
      page.state.others = 'hold';
      if (isXGone) page.devices.splice(0, 1);
      await page.release('heldWrite');
      expectSafe(!isDeviceCached(page), 'Kết quả tìm máy phải ra khỏi cache');
      expectSafe(!isMailCached(page), 'Bản cũ của A phải ra khỏi cache');
      await expectNoOldB(page);

      page.emails[1] = { ...page.emails[1]!, ...newB };
      page.state.others = 'serve';
      await clickButton('Thử lại');
      await waitForDetail();
      await openDialog(EDIT);
      await settle();
      const picked = screen.queryByTestId('picked-equipment')?.textContent ?? '';
      expectSafe(
        device === null ? picked.startsWith('Chưa chọn máy') : picked.includes(device.serial),
        'Ô máy phải theo bản mới của B',
      );
      expectSafe(!isXGone || !dialogShows('SN-0101'), 'Hộp không được còn máy đã rời phạm vi');
      type(PHONE, '0900000003');
      await pressInDialog(SAVE);
      await waitForSafe(() => page.writes().length === 2, 'Phải gửi được');
      expectWrites(page, [
        RERUN_COMMAND,
        {
          method: 'PUT',
          path: '/emails/302/manual',
          body: { ...EMPTY_BODY, equipment_id: device?.id ?? null, contact_phone: '0900000003' },
        },
      ]);
    },
  );

  it('hộp Bỏ qua cũng đóng và báo khi bản mới che máy', async () => {
    const page = await setup({ email: VISIBLE });
    await openDialog(IGNORE);
    type(NOTE, 'Thư thử');
    page.changeOnServer(HIDDEN_CASES[0]!.patch);
    await page.refetch();
    expect(isDialogOpen()).toBe(false);
    expectSafe(hasAlert(HIDDEN_DATA), 'Phải báo vì sao hộp đóng');
  });

  it('T06-19: bản mới chỉ đổi nội dung thì hộp, nháp và kết quả tìm máy giữ nguyên', async () => {
    const page = await setup({ email: VISIBLE });
    await openDialog(EDIT);
    await waitForDevice();
    type(REFERENCE, 'INC9');
    page.changeOnServer({
      manual: null,
      parsed: makeParsed({ contacts: [], enrich: { ...ENRICH, contact: null } }),
    });
    await page.refetch();
    expect(isDialogOpen()).toBe(true);
    expectSafe(field(REFERENCE).value === 'INC9', 'Nháp phải còn');
    expectSafe(isDeviceCached(page), 'Kết quả tìm máy phải còn');
  });
});

describe('EM-02: mở lại cùng thư trước khi lệnh cũ trả lời', SLOW, () => {
  setupMailboxTests();

  /** A → B → A: lượt mở mới đã tải xong thư trước khi lệnh của lượt cũ có kết quả. */
  async function reopenWhilePending(result: EmailActionResultDto | Error, isSourceOpen = false) {
    const page = await setup({ others: [makeQueued({ id: 302, subject: 'Thư mẫu 302' })] });
    page.state.write = 'hold';
    page.answerWith(result);
    await RERUN_COMMAND.send();
    await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
    await page.reopen();
    if (isSourceOpen) {
      await clickButton('Xem thư gốc');
      await settle();
    }
    expect(enabledActions()).toEqual([]);
    return page;
  }

  it.each([
    ['EMAIL_STATE_NOT_ALLOWED', false],
    ['EMAIL_STATE_NOT_ALLOWED', true],
    ['EMAIL_TEMPLATE_OFF', false],
    ['EMAIL_TEMPLATE_OFF', true],
  ])(
    'T06-20: 422 %s về muộn (khung thư gốc mở: %s) thì lượt mở mới khóa tới khi áp bản mới',
    async (code, isSourceOpen) => {
      const page = await reopenWhilePending(apiError(422, code), isSourceOpen);
      page.state.get = 'hold';
      page.changeOnServer({ state: 'LOI', reason: null, allowed_actions: ['REPROCESS'] });
      const before = page.detailGets();
      await page.release('heldWrite');
      expect(actionNames()).toEqual([EDIT, RERUN, IGNORE]);
      expect(enabledActions()).toEqual([]);
      expect(alertTexts().length).toBe(0);
      await page.release('heldGet');
      expect(enabledActions()).toEqual([RERUN]);
      expect(page.detailGets()).toBe(before + 1);
      expect(panelText('email-source-content') !== null).toBe(isSourceOpen);

      // Đã có bản mới thì lỗi nền về sau không khóa lại.
      page.state.get = apiError(500, 'INTERNAL_ERROR');
      await page.refetch();
      expect(enabledActions()).toEqual([RERUN]);
    },
  );

  it('T06-20: 422 về muộn, GET lại lỗi thì vẫn khóa và có nút tải lại', async () => {
    const page = await reopenWhilePending(apiError(422, 'EMAIL_STATE_NOT_ALLOWED'));
    page.state.get = apiError(500, 'INTERNAL_ERROR');
    await page.release('heldWrite');
    expect(enabledActions()).toEqual([]);
    page.state.get = 'serve';
    await clickButton(RELOAD);
    await settle();
    expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
    expect(buttons(RELOAD).length).toBe(0);
  });

  it('T06-20: 422 về khi đang ở thư khác thì mở lại vẫn khóa tới khi có bản mới', async () => {
    const page = await setup({ others: [makeQueued({ id: 302, subject: 'Thư mẫu 302' })] });
    page.state.write = 'hold';
    page.answerWith(apiError(422, 'EMAIL_STATE_NOT_ALLOWED'));
    await RERUN_COMMAND.send();
    act(() => page.router().navigate('/hop-thu/302'));
    await waitForSafe(() => pageShows('Thư mẫu 302'), 'Phải hiện thư B');
    await page.release('heldWrite');
    expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
    page.state.get = 'hold';
    act(() => page.router().navigate(PATH));
    await waitForDetail();
    await settle();
    expect(enabledActions()).toEqual([]);
    await page.release('heldGet');
    expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
  });

  it.each(DENIED.flatMap((item) => [true, false].map((open) => ({ ...item, open }))))(
    'T06-15, 16: $label về muộn (khung thư gốc mở: $open) thì lượt mở mới ẩn thư, báo, không đọc lại',
    async ({ result, text, open }) => {
      const page = await reopenWhilePending(result, open);
      const before = page.requests.filter(({ path }) => path.startsWith(DETAIL)).length;
      await page.release('heldWrite');
      const reads = () => page.requests.filter(({ path }) => path.startsWith(DETAIL)).length;
      expectSafeEqual(
        [panelText('email-header'), panelText('email-source'), actionNames().length],
        [null, null, 0],
        'Không được còn nội dung thư',
      );
      expectSafe(hasAlert(text), 'Phải báo đúng lý do, không đứng ở đang tải');
      expectSafe(!pageShows('Đã lưu'), 'Kết quả chỉ báo ở lượt đã gửi');
      expect(page.router().pathname === '/hop-thu/301').toBe(true);
      expect(reads()).toBe(before);
      expectSafe(!isMailCached(page), 'Chi tiết và thư gốc phải ra khỏi cache');

      // Mở lại từ đầu thì được đọc như thường.
      act(() => page.router().navigate('/hop-thu/302'));
      await waitForSafe(() => pageShows('Thư mẫu 302'), 'Thư B phải dùng được');
      expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
      act(() => page.router().navigate(PATH));
      await waitForDetail();
      await settle();
      expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
    },
  );

  it.each([
    ['403', apiError(403, 'FORBIDDEN'), FORBIDDEN_TEXT],
    ['404', apiError(404, 'NOT_FOUND'), NOT_FOUND_TEXT],
  ])(
    'P3: GET %s của lượt mở lại về trước, email null về sau thì báo thư ngoài phạm vi',
    async (_label, error, text) => {
      const page = await setup({ others: [makeQueued({ id: 302, subject: 'Thư mẫu 302' })] });
      page.state.write = 'hold';
      page.answerWith({ email: null });
      await RERUN_COMMAND.send();
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      act(() => page.router().navigate('/hop-thu/302'));
      await waitForSafe(() => pageShows('Thư mẫu 302'), 'Phải hiện thư B');
      page.state.get = error;
      act(() => page.router().navigate(PATH));
      await waitForSafe(() => hasAlert(text), 'Phải báo lỗi của GET');
      await settle();
      const before = page.requests.length;
      await page.release('heldWrite');
      expectSafe(hasAlert(OUT_OF_SCOPE) && !hasAlert(text), 'Phải theo kết quả mới của lệnh ghi');
      expect(buttons('Thử lại').length).toBe(0);
      expectSafe(!pageShows(LEFT_SCOPE), 'Không được báo kết quả ghi của lượt cũ');
      expect([page.router().pathname, page.requests.length]).toEqual(['/hop-thu/301', before]);
    },
  );

  it.each([
    ['403', apiError(403, 'FORBIDDEN'), FORBIDDEN_TEXT],
    ['404', apiError(404, 'NOT_FOUND'), NOT_FOUND_TEXT],
  ])(
    'P12: GET trả %s rồi kết quả ghi thành công đọc từ trước mới về thì không dựng lại thư',
    async (_label, error, text) => {
      const page = await setup({ others: [makeQueued({ id: 302, subject: 'Thư mẫu 302' })] });
      const goTo = async (path: string) => {
        act(() => page.router().navigate(path));
        await settle();
      };
      page.state.write = 'hold';
      page.answerWith({ email: makeQueued({ version: 4 }) });
      await RERUN_COMMAND.send();
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      await goTo('/hop-thu/302');
      page.state.get = error;
      await goTo(PATH);
      expectSafe(hasAlert(text), 'Phải báo lỗi của GET');
      await goTo('/hop-thu/302');
      await page.release('heldWrite');
      expectSafe(!isMailCached(page), 'Kết quả cũ không được vào lại cache');
      page.state.get = 'hold';
      await goTo(PATH);
      expectSafe(panelText('email-header') === null, 'GET mới chưa về thì không được hiện thư');
      await page.release('heldGet', apiError(500, 'INTERNAL_ERROR'));
      expectSafe(panelText('email-header') === null, 'GET mới hỏng thì cũng không được hiện thư');
      expectSafe(!isMailCached(page), 'Cache cũng không được có thư');
    },
  );

  it('T06-16: lượt mở mới bị từ chối thì bấm Thử lại đọc lại đúng một lần', async () => {
    const page = await reopenWhilePending(apiError(404, 'NOT_FOUND'), true);
    await page.release('heldWrite');
    const before = page.requests.length;
    await clickButton('Thử lại');
    await waitForDetail();
    await settle();
    expectSafeEqual(
      page.requests.slice(before).map(({ method, path }) => [method, path]),
      [['GET', DETAIL]],
      'Chỉ được đọc lại chi tiết',
    );
    expect([isDialogOpen(), panelText('email-source-content') === null]).toEqual([false, true]);
  });

  it.each(DENIED)('T06-03: $label của phiên cũ không ẩn thư ở phiên mới', async ({ result }) => {
    const page = await setup();
    page.state.write = 'hold';
    page.answerWith(result);
    await RERUN_COMMAND.send();
    await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
    page.session.bumpScopeGeneration();
    act(() => page.session.update({ scopeSeq: 1 }));
    await waitForDetail();
    await settle();
    await page.release('heldWrite');
    expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
  });

  it('T06-07: 503 về muộn thì lượt mở mới tải lại một lần ở nền, nút bấm được ngay', async () => {
    const page = await reopenWhilePending(apiError(503, 'EMAIL_PROCESS_FAILED'));
    page.changeOnServer({ version: 3, last_error: 'EML_READ_FAILED' });
    page.state.get = 'hold';
    const before = page.detailGets();
    await page.release('heldWrite');
    expect(page.detailGets()).toBe(before + 1);
    expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
    expect(alertTexts().length).toBe(0);
    await page.release('heldGet');
    expectSafe(
      panelText('email-processing')?.includes('Không mở được tệp thư gốc') === true,
      'Lỗi gần nhất phải theo bản mới',
    );
  });

  it('T06-06: 503 về khi đang ở thư khác thì không GET thư cũ, không báo trên thư đang xem', async () => {
    const page = await setup({ others: [makeQueued({ id: 302, subject: 'Thư mẫu 302' })] });
    page.state.write = 'hold';
    page.answerWith(apiError(503, 'EMAIL_PROCESS_FAILED'));
    await RERUN_COMMAND.send();
    act(() => page.router().navigate('/hop-thu/302'));
    await waitForSafe(() => pageShows('Thư mẫu 302'), 'Phải hiện thư B');
    await settle();
    const before = page.requests.length;
    await page.release('heldWrite');
    expect(page.requests.length).toBe(before);
    expect(alertTexts().length).toBe(0);
  });

  it('T06-07: GET nền đã bị từ chối thì 503 về muộn không đọc lại thư', async () => {
    const page = await setup();
    page.state.write = 'hold';
    page.answerWith(apiError(503, 'EMAIL_PROCESS_FAILED'));
    await RERUN_COMMAND.send();
    await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
    page.state.get = apiError(404, 'NOT_FOUND');
    await page.refetch();
    page.state.get = 'serve';
    const before = page.detailGets();
    await page.release('heldWrite');
    expect(page.detailGets()).toBe(before);
    expectSafe(panelText('email-header') === null, 'Thư phải vẫn ẩn');
  });
});

describe('EM-02: thư khác phải đọc lại khi một thư có kết quả ghi', SLOW, () => {
  setupMailboxTests();

  /** Đã xem B và C, rồi gửi Chạy lại ở A và giữ lại. */
  async function sendFromA(result: EmailActionResultDto | Error, command = RERUN_COMMAND) {
    const page = await setup({ others: [MAIL_B, MAIL_C] });
    for (const id of [302, 303]) {
      await openMail(page, id);
      await waitForSafe(() => pageShows(`Thư mẫu ${id}`), 'Phải hiện thư khác');
    }
    await openMail(page, 301);
    page.state.write = 'hold';
    page.answerWith(result);
    await command.send();
    await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
    return page;
  }

  /** A vẫn thấy: máy chủ tính lại cả chuỗi, nên B có thể vừa khớp máy riêng ở trạm khác. */
  const STILL_VISIBLE = [
    { label: 'email mới sau Chạy lại', result: { email: makeQueued({ version: 4 }) } },
    {
      label: 'email mới sau Bỏ qua',
      result: { email: makeQueued({ version: 4, state: 'BO_QUA', allowed_actions: [] }) },
      command: IGNORE_COMMAND,
    },
  ];

  it.each(
    [...DENIED, ...STILL_VISIBLE].flatMap((item) =>
      [false, true].map((open) => ({ command: RERUN_COMMAND, ...item, open })),
    ),
  )(
    'P11, P13: B đang mở (khung thư gốc mở: $open) thì A nhận $label là B không còn hiện bản cũ',
    async ({ result, command, open }) => {
      const page = await sendFromA(result, command);
      await openMail(page, 302);
      if (open) await openSource();
      page.state.others = 'hold';
      await page.release('heldWrite');
      await expectNoOldB(page);
      expectSafe(!pageShows('Thư mẫu 301'), 'Không được hiện nội dung của A');
    },
  );

  it.each([...DENIED, STILL_VISIBLE[0]!])(
    'P11: A nhận $label rồi mới mở lại B, C thì chờ GET mới',
    async ({ result }) => {
      const page = await sendFromA(result);
      await page.release('heldWrite');
      expect([isCached(page, 302), isCached(page, 303)]).toEqual([false, false]);
      page.state.others = 'hold';
      await openMail(page, 302);
      await expectNoOldB(page);
    },
  );

  it('P11: GET chi tiết của A bị từ chối thì mở lại B cũng phải chờ GET mới', async () => {
    const page = await setup({ others: [MAIL_B] });
    await openMail(page, 302);
    await waitForSafe(() => pageShows('Thư mẫu 302'), 'Phải hiện thư B');
    page.state.get = apiError(404, 'NOT_FOUND');
    await openMail(page, 301);
    page.state.others = 'hold';
    await openMail(page, 302);
    await expectNoOldB(page);
  });

  it('P14: A đã bị GET từ chối rồi mới có email null thì B vẫn phải chờ GET mới', async () => {
    const page = await sendFromA({ email: null });
    page.state.get = apiError(404, 'NOT_FOUND');
    await openMail(page, 302);
    await openMail(page, 301);
    expectSafe(hasAlert(NOT_FOUND_TEXT) && !isCached(page, 301), 'A phải đã bị từ chối');
    await openMail(page, 302);
    await waitForSafe(() => pageShows('Thư mẫu 302'), 'Phải hiện thư B');
    page.state.others = 'hold';
    await page.release('heldWrite');
    await expectNoOldB(page);
  });

  it.each([...DENIED, STILL_VISIBLE[0]!])(
    'N6: A nhận $label, B còn quyền và đang mở thư gốc thì đọc chi tiết rồi mới đọc thư gốc, mỗi khóa một lần',
    async ({ result }) => {
      const page = await sendFromA(result);
      await openMail(page, 302);
      await openSource();
      page.state.others = 'hold';
      const before = page.requests.length;
      const paths = () =>
        page.requests
          .slice(before)
          .filter(({ path }) => path.startsWith('/emails/302'))
          .map(({ path }) => path);
      await page.release('heldWrite');
      expect(paths()).toEqual(['/emails/302']);
      await page.release('heldOthers');
      await waitForSafe(() => panelText('email-source-content') !== null, 'Khung phải tự đọc lại');
      await settle();
      expect(paths()).toEqual(['/emails/302', '/emails/302/source']);
    },
  );

  it('P11: B vẫn trong phạm vi thì đọc lại đúng một lần rồi dùng tiếp được', async () => {
    const page = await sendFromA({ email: null });
    await openMail(page, 302);
    page.state.others = 'hold';
    const before = page.gets('/emails/302').length;
    await page.release('heldWrite');
    await page.release('heldOthers');
    expectSafe(pageShows('Thư mẫu 302'), 'Có bản mới thì B phải hiện lại');
    expect(enabledActions()).toEqual([EDIT, RERUN, IGNORE]);
    expect(page.gets('/emails/302').length).toBe(before + 1);
  });
});

describe('EM-02: kết quả của lệnh ghi ở mọi nơi người dùng có thể đang đứng', SLOW, () => {
  setupMailboxTests();

  const RESULTS = {
    'email null': { email: null },
    'email mới': { email: makeQueued({ version: 4 }) },
    '404': apiError(404, 'NOT_FOUND'),
    '409': apiError(409, 'STALE_VERSION'),
    '422': apiError(422, 'EMAIL_STATE_NOT_ALLOWED'),
    '503': apiError(503, 'EMAIL_PROCESS_FAILED'),
    'đứt mạng': new TypeError('Failed to fetch'),
  };
  type Result = keyof typeof RESULTS;
  type Place =
    'A đang mở' | 'danh sách' | 'B' | 'C' | 'A mở lại' | 'đang đăng xuất' | 'ngoài hộp thư';

  interface Screen {
    /** Mọi câu báo, cả lỗi lẫn thành công. Khối lỗi gồm cả chữ của nút thử lại. */
    alerts: string[];
    loading: boolean;
    mails: number[];
    /** Tên các nút thao tác đang hiện, có thứ tự, và các nút trong đó bấm được. */
    names: string[];
    enabled: string[];
  }
  const readScreen = (): Screen => ({
    alerts: noticeTexts(),
    loading: screen.queryAllByTestId('loading-skeleton-row').length > 0,
    mails: [301, 302, 303].filter((id) => pageShows(`Thư mẫu ${id}`)),
    names: actionNames(),
    enabled: enabledActions(),
  });

  /** Sau kết quả, mọi GET đều bị giữ: đã gửi GET nào, cache còn thư nào (kèm phiên bản), màn hiện gì. */
  async function observe(page: Page, result: Result, place: Place) {
    await waitForRows([301, 302, 303]);
    for (const id of [302, 303, 301]) await goTo(page, `/hop-thu/${id}?tu=hang-doi`);
    page.state.write = 'hold';
    page.answerWith(RESULTS[result]);
    await RERUN_COMMAND.send();
    await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
    if (place === 'danh sách') await goTo(page, '/hang-doi-thu');
    if (place === 'B' || place === 'A mở lại') await goTo(page, '/hop-thu/302?tu=hang-doi');
    if (place === 'C') await goTo(page, '/hop-thu/303?tu=hang-doi');
    if (place === 'A mở lại') await goTo(page, PATH);
    if (place === 'đang đăng xuất') act(() => page.session.update({ isLoggingOut: true }));
    if (place === 'ngoài hộp thư') await goTo(page, '/tai-khoan');
    page.state.get = 'hold';
    page.state.list = 'hold';
    page.state.others = 'hold';
    const before = page.requests.length;
    await page.release('heldWrite');
    const cached = page.queryClient
      .getQueryCache()
      .findAll({ queryKey: ['mailbox'] })
      .filter(({ state }) => state.data !== undefined)
      .map(({ queryKey, state }) =>
        queryKey[1] === 'queue'
          ? 'danh sách'
          : queryKey[1] === 'queueAlert'
            ? 'cảnh báo'
            : `${String(queryKey[3])}v${(state.data as EmailDetailDto).version}`,
      );
    if (place === 'đang đăng xuất') act(() => page.session.update({ isLoggingOut: false }));
    await settle();
    return {
      gets: page.requests
        .slice(before)
        .map(({ path }) => path.replace('/emails/', ''))
        .sort()
        .join(' '),
      cached: [...new Set(cached)].sort().join(' '),
      screen: readScreen(),
    };
  }

  const BLANK: Screen = { alerts: [], loading: false, mails: [], names: [], enabled: [] };
  const LOADING: Screen = { ...BLANK, loading: true };
  const LIST: Screen = { ...BLANK, mails: [301, 302, 303] };
  const mail = (id: number, enabled = ALL_ACTIONS): Screen => ({
    ...BLANK,
    mails: [id],
    names: ALL_ACTIONS,
    enabled,
  });
  const withAlert = (shown: Screen, text: string): Screen => ({ ...shown, alerts: [text] });
  type Row = [gets: string, cached: string, shown: Screen];
  /** Có kết quả thì mọi bản cũ mất ở mọi nơi, nên năm nơi này như nhau. */
  const DROPPED = {
    'danh sách': ['queue queue queue/alert', '', LOADING],
    B: ['302', '', LOADING],
    C: ['303', '', LOADING],
    'đang đăng xuất': ['301', '', LOADING],
    'ngoài hộp thư': ['', '', BLANK],
  } satisfies Partial<Record<Place, Row>>;
  const KEPT = '301v3 302v3 303v3 danh sách';
  /** Khi đang ở hàng đợi thì cảnh báo còn gắn (gcTime: 0 bỏ khi rời màn). */
  const KEPT_ON_QUEUE = '301v3 302v3 303v3 cảnh báo danh sách';
  /** Lệnh hỏng mà không mất quyền thì nơi khác không đổi gì và dùng được ngay. */
  const UNTOUCHED = {
    'danh sách': ['', KEPT_ON_QUEUE, LIST],
    B: ['', KEPT, mail(302)],
    C: ['', KEPT, mail(303)],
    'ngoài hộp thư': ['', KEPT, BLANK],
  } satisfies Partial<Record<Place, Row>>;
  const EXPECTED: Record<Result, Record<Place, Row>> = {
    'email null': {
      'A đang mở': [
        '/me/preferences queue queue queue/alert',
        '',
        withAlert(LOADING, `Đã lưu. ${LEFT_SCOPE}.`),
      ],
      'A mở lại': ['', '', withAlert(BLANK, OUT_OF_SCOPE)],
      ...DROPPED,
    },
    'email mới': {
      'A đang mở': ['301', '', withAlert(LOADING, DONE_TEXT[RERUN]!)],
      'A mở lại': ['301', '', LOADING],
      ...DROPPED,
    },
    '404': {
      'A đang mở': ['', '', withAlert(BLANK, withRetry(NOT_FOUND_TEXT))],
      'A mở lại': ['', '', withAlert(BLANK, withRetry(NOT_FOUND_TEXT))],
      ...DROPPED,
    },
    '409': {
      'A đang mở': [
        '301',
        KEPT,
        withAlert(
          mail(301, []),
          'Dữ liệu đã được người khác cập nhật. Vui lòng tải lại trước khi lưu.',
        ),
      ],
      'A mở lại': ['301', KEPT, mail(301, [])],
      'đang đăng xuất': ['301', KEPT, mail(301, [])],
      ...UNTOUCHED,
    },
    '422': {
      'A đang mở': [
        '301',
        KEPT,
        withAlert(mail(301, []), 'Thao tác này không dùng được với trạng thái hiện tại của thư.'),
      ],
      'A mở lại': ['301', KEPT, mail(301, [])],
      'đang đăng xuất': ['301', KEPT, mail(301, [])],
      ...UNTOUCHED,
    },
    '503': {
      'A đang mở': [
        '301',
        KEPT,
        withAlert(mail(301), 'Chạy lại phân tích thư không thành công. Vui lòng thử lại sau.'),
      ],
      'A mở lại': ['301', KEPT, mail(301)],
      'đang đăng xuất': ['301', KEPT, mail(301)],
      ...UNTOUCHED,
    },
    'đứt mạng': {
      'A đang mở': [
        '',
        KEPT,
        withAlert(mail(301), 'Không thể kết nối tới máy chủ. Vui lòng kiểm tra mạng và thử lại.'),
      ],
      'A mở lại': ['', KEPT, mail(301)],
      // Dựng lại màn thì tự đọc lại, không phải vì kết quả của lệnh.
      'đang đăng xuất': ['301', KEPT, mail(301)],
      ...UNTOUCHED,
    },
  };

  it.each(
    Object.entries(EXPECTED).flatMap(([result, places]) =>
      Object.entries(places).map(([place, row]) => ({
        result: result as Result,
        place: place as Place,
        row,
      })),
    ),
  )(
    'nhận $result khi $place: đúng GET, cache, màn; thả GET rồi mở B thì đủ ba nút',
    async ({ result, place, row: [gets, cached, shown] }) => {
      const page = await setup({ path: '/hang-doi-thu', others: [MAIL_B, MAIL_C] });
      expect(await observe(page, result, place)).toEqual({ gets, cached, screen: shown });

      page.state.get = 'serve';
      page.state.list = 'serve';
      page.state.others = 'serve';
      for (const held of ['heldGet', 'heldList', 'heldOthers'] as const) await page.release(held);
      await openMail(page, 302);
      expect(readScreen()).toEqual(mail(302));
      await openDialog(EDIT);
    },
  );

  it.each([{ label: 'email mới', result: RESULTS['email mới'] }, ...DENIED])(
    'lệnh nhận $label khi trang đã gỡ và người dùng ở ngoài hộp thư thì khóa tự mở, cache trống, 0 GET thư',
    async ({ result }) => {
      const page = await setup({ others: [MAIL_B] });
      const lock = renderHook(() => useScopedWriteState(ME_ID, 0, MAILBOX_LOCK_ID));
      page.state.write = 'hold';
      page.answerWith(result);
      await RERUN_COMMAND.send();
      await waitForSafe(() => page.writes().length === 1, 'Lệnh ghi phải đang chờ');
      await openMail(page, 302);
      await goTo(page, '/tai-khoan');
      expect(lock.result.current.phase).toBe('writing');
      const before = page.mailGets().length;
      await page.release('heldWrite');
      expect(lock.result.current.phase).toBe('idle');
      expect(page.mailGets().length).toBe(before);
      expect([isCached(page, 301), isCached(page, 302), isInListCache(page, 302)]).toEqual([
        false,
        false,
        false,
      ]);
    },
  );
});

describe('EM-02: không đụng số liệu của màn Giám sát thư', SLOW, () => {
  setupMailboxTests();

  it.each([
    { label: 'lệnh thành công', result: { email: makeQueued({ version: 4 }) } },
    { label: 'lệnh trả email null', result: { email: null } },
    { label: 'lệnh nhận 404', result: apiError(404, 'NOT_FOUND') },
    { label: 'GET chi tiết bị từ chối', get: apiError(403, 'FORBIDDEN') },
    {
      label: 'GET chi tiết che thêm máy',
      patch: { manual: makeManual({ equipment_hidden: true }) },
    },
  ])(
    '$label khi GET số liệu đang chờ thì GET đó không bị hủy, số cũ còn, không GET thêm',
    async ({ result, get, patch }) => {
      const page = await setup({
        permissions: ['email.handle', 'equipment.view', 'email_template.manage'],
      });
      const key = mailboxKeys.health(ME_ID);
      page.queryClient.setQueryData(key, makeHealth());
      const health = renderHook(() => useEmailHealth(), {
        wrapper: page.session.createWrapper(page.queryClient),
      });
      await settle();
      const readHealth = () => [
        health.result.current.data?.queue.waiting,
        page.queryClient.getQueryState(key)?.fetchStatus,
        page.gets('/emails/health').length,
      ];
      expect(readHealth()).toEqual([4, 'fetching', 1]);

      if (result !== undefined) {
        page.answerWith(result);
        await RERUN_COMMAND.send();
      } else {
        if (get !== undefined) page.state.get = get;
        if (patch !== undefined) page.changeOnServer(patch);
        await page.refetch();
      }
      await settle();
      expect(readHealth()).toEqual([4, 'fetching', 1]);
      await act(async () => {
        page.state.heldHealth.resolve(makeHealth({ queue: { waiting: 9 } }));
        await page.state.heldHealth.promise;
      });
      await settle();
      expect(readHealth()).toEqual([9, 'idle', 1]);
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
    expect(equipmentGets(other).length).toBe(0);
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

  it.each([
    ['bảng', 80],
    ['thẻ điện thoại', 24],
  ])('kết quả tìm máy ở %s có đủ S/N, mã máy, loại máy, chi nhánh, trạm', async (_label, width) => {
    const media = mockMediaWidth(width);
    const branch = (address: string | null) => ({ id: 31, name: 'Nhánh Một', address });
    await setup({
      devices: [
        { ...DEVICES[0]!, id: 501, branch: branch('Số 31 Đường Mẫu') },
        { ...DEVICES[0]!, id: 502, branch: branch(null) },
        { ...DEVICES[0]!, id: 503, branch: null },
      ],
    });
    await openDialog(EDIT);
    await waitForDevices([501, 502, 503]);
    const labels = ['Số S/N', 'Mã máy', 'Loại máy', 'Chi nhánh', 'Trạm'];
    const rowText = (id: number) => {
      const row = screen.getByTestId(`picker-row-${id}`).cloneNode(true) as HTMLElement;
      row.querySelectorAll('style').forEach((item) => item.remove());
      return row.textContent;
    };
    const valuesOf = (branchText: string) => [
      'SN-0101',
      '00900001',
      'I60XL',
      branchText,
      'Trạm Cha',
    ];
    if (width === 80) {
      expectSafeEqual(
        Array.from(dialog()!.querySelectorAll('thead th'), (item) => item.textContent),
        [...labels, 'Thao tác'],
        'Bảng phải đủ cột',
      );
    }
    for (const [id, text] of [
      [501, 'Nhánh MộtSố 31 Đường Mẫu'],
      [502, 'Nhánh Một'],
      [503, '—'],
    ] as const) {
      const expected =
        width === 80
          ? valuesOf(text).join('')
          : valuesOf(text)
              .map((value, index) => (index === 0 ? value : `${labels[index]}${value}`))
              .join('');
      expectSafe(rowText(id) === `${expected}Chọn`, 'Dòng máy phải đúng từng mục');
    }
    media.restore();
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
    expect(equipmentGets(page).length).toBe(0);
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

  it('P19: máy có sẵn X, vừa chọn Y mà lần tìm sau nhận 403 thì quay về X và gửi đúng X', async () => {
    const page = await setup({ email: { manual: makeManual({ equipment: EQUIPMENT }) } });
    await openDialog(EDIT);
    searchDevice('00900002');
    await waitForDevices([102]);
    await pressInDialog('Chọn máy SN-0102');
    expectSafe(picked().includes('SN-0102'), 'Phải chọn được Y');
    page.state.devices = apiError(403, 'FORBIDDEN');
    searchDevice('0090000');
    await waitForSafe(() => picked().includes('SN-0101'), 'Bị từ chối thì quay về máy của thư');
    type(PHONE, '0900000003');
    await pressInDialog(SAVE);
    await waitForSafe(() => dialog() === null, 'Phải lưu được');
    expectWrites(page, [
      {
        ...EDIT_COMMAND,
        body: { ...EMPTY_BODY, equipment_id: 101, contact_phone: '0900000003' },
      },
    ]);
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

  it('T06-09: đóng rồi mở lại hộp thì tìm lại từ mã máy đọc được, nháp và lần tìm cũ mất', async () => {
    const page = await setup();
    await openDialog(EDIT);
    await waitForDevices([101]);
    type(REFERENCE, 'INC9');
    searchBy('S/N');
    searchDevice('SN-0103');
    await waitForDevices([103]);
    await pressInDialog('Chọn máy SN-0103');
    type(SEARCH, 'SN-02');
    await pressInDialog('Hủy');
    await waitForSafe(() => dialog() === null, 'Hộp phải đóng');
    await openDialog(EDIT);
    await waitForDevices([101]);
    await settle();
    expect(pickerRows()).toEqual([101]);
    expectSafe(
      field(REFERENCE).value === '' && picked().startsWith('Chưa chọn máy'),
      'Nháp cũ không được còn',
    );
    expectSafe(
      field(SEARCH).value === '00900001' && field('Mã máy').checked && !field('S/N').checked,
      'Phải tìm theo mã máy đọc được',
    );
    expectSafeEqual(
      equipmentGets(page),
      [
        { ...FIRST, terminal_no: '00900001' },
        { ...FIRST, serial_no: 'SN-0103' },
        { ...FIRST, terminal_no: '00900001' },
      ],
      'Mở lại thì gửi đúng một GET theo mã máy đọc được',
    );
  });
});
