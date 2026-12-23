import { act, fireEvent, screen, within } from '@testing-library/react';
import type { CustomerConfigDto, UpdateCustomerConfigInput } from '@vpm/shared';
import { expectSafe } from '../../e2e/helpers-core';
import {
  advanceClock,
  customerSession,
  makeConfig,
  mockCustomerApi,
  NOT_HANDLED,
  refetchInBackground,
  renderCustomers,
  settle,
  type MockOptions,
} from './customers';
import { createDeferred } from './deferred';
import { waitForSafe } from './safe-dom';

export const CONFIG_PATH = '/customers/20/config';
export const CONFIG_KEY = ['customers', 'getConfig', 5, 20] as const;
export const SAVE = 'Lưu cấu hình';
export const DISCARD = 'Bỏ thay đổi';
export const SAVED_TEXT = 'Đã lưu "Cấu hình khách hàng".';
export const CONFLICT_TEXT = 'Dữ liệu này vừa được thay đổi ở nơi khác';

export const block = () => screen.getByTestId('customer-config');
export const inBlock = () => within(block());
export const box = (name: string) => inBlock().getByRole<HTMLInputElement>('textbox', { name });
export const hasBox = (name: string) => inBlock().queryByRole('textbox', { name }) !== null;
export const event = (name: string) => inBlock().getByRole<HTMLInputElement>('checkbox', { name });
export const configButton = (name: string) =>
  inBlock().getByRole<HTMLButtonElement>('button', { name });
export const press = (name: string) => fireEvent.click(configButton(name));
/** Bấm bằng chuột như trình duyệt: nhấn xuống là nút lấy tiêu điểm, trừ khi sự kiện bị chặn. */
export function mousePress(name: string): void {
  const button = configButton(name);
  fireEvent.pointerDown(button);
  if (fireEvent.mouseDown(button)) button.focus();
  fireEvent.pointerUp(button);
  fireEvent.mouseUp(button);
  fireEvent.click(button);
}
export const typeIn = (name: string, value: string) =>
  fireEvent.change(box(name), { target: { value } });
export const isFormShown = () =>
  inBlock().queryByRole('checkbox', { name: 'Tạo mới' }) !== null && hasBox('Địa chỉ nhận 1');
export const blockShows = (text: string) =>
  [
    block().textContent ?? '',
    ...Array.from(block().querySelectorAll('input'), (input) => input.value),
  ].some((item) => item.includes(text));

/** Giá trị đang hiện của mọi ô địa chỉ hay mẫu có nhãn theo dạng này, đúng thứ tự trên trang. */
export const valuesOf = (label: RegExp) =>
  inBlock()
    .queryAllByRole<HTMLInputElement>('textbox', { name: label })
    .map((input) => input.value);

/** Chữ lỗi gắn với một ô của khối qua aria-describedby. */
export function configErrorOf(control: HTMLElement): string {
  const ids = control.getAttribute('aria-describedby')?.split(' ') ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
}

/** So thân PUT cấu hình trong bộ nhớ, đúng cả thứ tự, để không in địa chỉ khi trượt. */
export function expectConfigBody(
  body: Record<string, unknown> | undefined,
  expected: UpdateCustomerConfigInput,
  message: string,
): void {
  const canonical = (value: unknown): unknown =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, item]) => [key, canonical(item)]),
        )
      : Array.isArray(value)
        ? value.map(canonical)
        : value;
  expectSafe(JSON.stringify(canonical(body)) === JSON.stringify(canonical(expected)), message);
}

export const inputOf = (
  config: CustomerConfigDto,
  baseVersion: number | null,
): UpdateCustomerConfigInput => ({
  bank_notify_config: config.bank_notify_config,
  d10_review_rules: config.d10_review_rules,
  base_version: baseVersion,
});

export const FIRST = 'Địa chỉ nhận 1';
export const DRAFT = 'nhap@example.com';
export const OTHER = 'nguoi.khac@example.com';
export const OLD = 'nhan.1@example.com';

export async function renderConfig(options?: MockOptions, session = customerSession()) {
  const api = mockCustomerApi(options);
  const view = renderCustomers('/khach-hang/20', { session });
  await screen.findByTestId('customer-config');
  return { ...api, ...view };
}

export async function renderLoadedConfig(options?: MockOptions, session = customerSession()) {
  const view = await renderConfig(options, session);
  await waitForSafe(
    () => inBlock().queryAllByRole('checkbox').length > 0,
    'Cấu hình phải tải xong',
  );
  return view;
}

export const withFirst = (value: string): Partial<CustomerConfigDto> => ({
  bank_notify_config: { ...makeConfig().bank_notify_config, to: [value] },
});
const isGet = ({ method, path }: { method: string; path: string }) =>
  method === 'GET' && path === CONFIG_PATH;
const isPut = ({ method, path }: { method: string; path: string }) =>
  method === 'PUT' && path === CONFIG_PATH;
export const firstIs = (value: string) => box(FIRST).value === value;

/** Ô nhập, công tắc, thêm, xóa, Lưu, Bỏ thay đổi: cái nào đang bấm được. */
export const enabled = () => ({
  field: !box(FIRST).disabled,
  toggle: !event('Tạo mới').disabled,
  add: !configButton('Thêm địa chỉ nhận').disabled,
  remove: !configButton('Xóa địa chỉ nhận 1').disabled,
  save: !(
    inBlock().queryByRole<HTMLButtonElement>('button', { name: SAVE }) ??
    configButton('Đang lưu...')
  ).disabled,
  discard: !configButton(DISCARD).disabled,
});
const EDITABLE = { field: true, toggle: true, add: true, remove: true };
export const CLEAN = { ...EDITABLE, save: false, discard: false };
export const DIRTY = { ...EDITABLE, save: true, discard: true };
export const LOCKED = {
  field: false,
  toggle: false,
  add: false,
  remove: false,
  save: false,
  discard: false,
};

/** Máy chủ giả điều khiển được: GET trả, giữ hay lỗi, và giữ PUT. */
export function control() {
  const state = {
    get: 'serve' as 'serve' | 'same-time' | 'hold' | Error,
    /** Áp cho GET kể từ lúc nhận PUT. */
    getAfterPut: null as 'same-time' | 'hold' | Error | null,
    put: 'serve' as 'serve' | 'hold' | Error,
    heldGet: createDeferred<void>(),
    heldPut: createDeferred<void>(),
  };
  const handler: MockOptions['handler'] = (request, serve) => {
    if (isPut(request)) {
      if (state.getAfterPut !== null) state.get = state.getAfterPut;
      if (state.put instanceof Error) throw state.put;
      return state.put === 'hold' ? state.heldPut.promise.then(serve) : NOT_HANDLED;
    }
    if (isGet(request)) {
      if (state.get instanceof Error) throw state.get;
      if (state.get === 'hold') return state.heldGet.promise.then(serve);
      return state.get === 'same-time' ? serve() : NOT_HANDLED;
    }
    // GET khác không được đẩy giờ khi đang cần cùng mốc.
    return request.method === 'GET' && state.get === 'same-time' ? serve() : NOT_HANDLED;
  };
  return { state, handler };
}

export async function setupConfig(options: MockOptions = {}) {
  const { state, handler } = control();
  const view = await renderLoadedConfig({ handler, ...options });
  const refetch = async () => {
    act(() => refetchInBackground(view.queryClient, CONFIG_KEY));
    await settle();
  };
  const release = (which: 'heldGet' | 'heldPut') =>
    act(async () => {
      advanceClock();
      state[which].resolve();
      await Promise.resolve();
    });
  const makeDirty = () => typeIn(FIRST, DRAFT);
  return { ...view, state, refetch, release, makeDirty };
}
