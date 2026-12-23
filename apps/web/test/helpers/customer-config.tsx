import { fireEvent, screen, within } from '@testing-library/react';
import type { CustomerConfigDto, UpdateCustomerConfigInput } from '@vpm/shared';
import { expectSafe } from '../../e2e/helpers-core';
import { customerSession, mockCustomerApi, renderCustomers, type MockOptions } from './customers';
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

export async function renderConfig(options?: MockOptions, session = customerSession()) {
  const api = mockCustomerApi(options);
  const view = renderCustomers('/khach-hang/20', { session });
  await screen.findByTestId('customer-config');
  return { ...api, ...view };
}

export async function renderLoadedConfig(options?: MockOptions, session = customerSession()) {
  const view = await renderConfig(options, session);
  await waitForSafe(
    () => inBlock().queryAllByRole('checkbox').length === 7,
    'Cấu hình phải tải xong',
  );
  return view;
}
