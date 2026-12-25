import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  clickReady,
  field,
  mockCustomerApi,
  noDialog,
  pageButton,
  renderCustomers,
  saveButton,
  setupCustomerTests,
  type,
} from '../../../test/helpers/customers';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { vpmTheme } from '../../theme/theme';
import { AdminAlert } from './AdminAlert';
import { FormModalShell, type FormModalShellProps } from './FormModalShell';

const NOTICE = 'form-modal-notice';
const notice = () => screen.queryByTestId(NOTICE);
const dialog = () => screen.getByRole('dialog');
const isFocused = (element: Element | null) =>
  element !== null && document.activeElement === element;

/** Mantine đưa tiêu điểm vào hộp trễ một nhịp. Không chờ thì ca có thể xanh giả. */
const focusEntersDialog = () =>
  waitForSafe(() => dialog().contains(document.activeElement), 'Tiêu điểm phải vào hộp khi mở');

describe('FormModalShell: cảnh báo sau khi lưu', () => {
  let media: MockMediaController;
  let scrollIntoView: ReturnType<typeof vi.fn<(options?: ScrollIntoViewOptions) => void>>;
  const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');

  beforeEach(() => {
    media = mockMediaWidth(80);
    scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
  });

  afterEach(() => {
    media.restore();
    if (original === undefined) {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    } else {
      Object.defineProperty(Element.prototype, 'scrollIntoView', original);
    }
  });

  type Overrides = Partial<FormModalShellProps>;

  function renderShell(initial: Overrides = {}, env: 'test' | 'default' = 'test') {
    const ui = (overrides: Overrides) => (
      <MantineProvider env={env} theme={vpmTheme}>
        <FormModalShell
          opened
          title="Hộp mẫu"
          isSubmitting={false}
          submitLabel="Lưu"
          cancelLabel="Hủy"
          onClose={() => {}}
          onSubmit={() => {}}
          {...overrides}
        >
          {overrides.children ?? <input aria-label="Ô mẫu" />}
        </FormModalShell>
      </MantineProvider>
    );
    const view = render(ui(initial));
    return { update: (overrides: Overrides) => view.rerender(ui(overrides)) };
  }

  /** Người dùng đang ở một ô của hộp. */
  async function focusField() {
    await focusEntersDialog();
    const input = within(dialog()).getByRole('textbox', { name: 'Ô mẫu' });
    input.focus();
    expectSafe(isFocused(input), 'Ô mẫu phải nhận được tiêu điểm');
    return input;
  }

  function expectMovedToNotice() {
    expectSafe(isFocused(notice()), 'Tiêu điểm phải ở vùng cảnh báo');
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expectSafe(scrollIntoView.mock.contexts[0] === notice(), 'Phải cuộn tới đúng vùng cảnh báo');
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
  }

  it('KH-10 [Bố cục]: ở điện thoại, phần cuộn không phải cột flex nên khối trong thân hộp không bị ép', () => {
    media.setWidth(30);
    renderShell({ generalError: 'Lỗi mẫu' });
    const scroller = dialog().querySelector<HTMLElement>('form > div');
    const column = scroller?.firstElementChild;
    expectSafe(scroller?.style.overflowY === 'auto', 'Thân hộp phải là phần cuộn');
    expectSafe(
      scroller?.classList.contains('mantine-Stack-root') === false,
      'Phần cuộn không được là cột flex',
    );
    expectSafe(
      column instanceof HTMLElement &&
        column.classList.contains('mantine-Stack-root') &&
        column.style.height === '' &&
        column.contains(notice()),
      'Cột nội dung phải nằm trong phần cuộn và cao tự nhiên',
    );
  });

  it('KH-1: lưu xong có lỗi chung thì tiêu điểm và khung nhìn tới vùng cảnh báo', async () => {
    const { update } = renderShell();
    await focusField();
    update({ isSubmitting: true });
    expect(notice()).toBeNull();
    update({ generalError: 'Lỗi mẫu' });
    expectMovedToNotice();
    expect(within(notice()!).getByRole('alert').textContent).toBe('Lỗi mẫu');
  });

  it('KH-2: lưu xong có cảnh báo của màn thì tiêu điểm và khung nhìn tới vùng cảnh báo', async () => {
    const { update } = renderShell();
    await focusField();
    update({ isSubmitting: true });
    update({ notice: <AdminAlert variant="warning">Cảnh báo mẫu</AdminAlert> });
    expectMovedToNotice();
    expect(within(notice()!).getByRole('alert').textContent).toBe('Cảnh báo mẫu');
  });

  it('KH-2: lỗi chung đứng trước cảnh báo của màn, trong cùng một vùng', () => {
    renderShell({
      generalError: 'Lỗi mẫu',
      notice: <AdminAlert variant="warning">Cảnh báo mẫu</AdminAlert>,
    });
    expect(
      within(notice()!)
        .getAllByRole('alert')
        .map((item) => item.textContent),
    ).toEqual(['Lỗi mẫu', 'Cảnh báo mẫu']);
  });

  it('KH-3: mở hộp đã có sẵn cảnh báo thì không giành tiêu điểm', async () => {
    const { update } = renderShell({ generalError: 'Lỗi mẫu' });
    await focusEntersDialog();
    const input = await focusField();
    update({ generalError: 'Lỗi mẫu', title: 'Hộp mẫu, dựng lại' });
    expectSafe(isFocused(input), 'Tiêu điểm phải ở nguyên ô mẫu');
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('KH-3: cảnh báo mới hiện hoặc đổi chữ khi không vừa lưu xong thì không giành tiêu điểm', async () => {
    const { update } = renderShell();
    const input = await focusField();
    update({ notice: 'Cảnh báo mẫu' });
    update({ notice: 'Cảnh báo đổi chữ' });
    expect(notice()).not.toBeNull();
    // Bắt đầu lưu khi cảnh báo cũ còn hiện cũng chưa phải lưu xong.
    update({ notice: 'Cảnh báo đổi chữ', isSubmitting: true });
    expectSafe(isFocused(input), 'Tiêu điểm phải ở nguyên ô mẫu');
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('KH-3: hộp đóng cùng lúc lưu xong thì không giành tiêu điểm, dù còn đang mờ dần', async () => {
    const { update } = renderShell({}, 'default');
    await focusField();
    update({ isSubmitting: true, generalError: 'Lỗi mẫu' });
    update({ opened: false, generalError: 'Lỗi mẫu' });
    expect(notice()).not.toBeNull();
    expectSafe(!isFocused(notice()), 'Hộp đang đóng thì không được giành tiêu điểm');
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('KH-4: lưu xong chỉ có lỗi ô, hoặc không có lỗi, thì không có vùng cảnh báo và không dời tiêu điểm', async () => {
    const fieldWith = (error: string | null) => (
      <>
        <input aria-label="Ô mẫu" />
        {error === null ? null : <p>{error}</p>}
      </>
    );
    const { update } = renderShell({ children: fieldWith(null) });
    const input = await focusField();
    for (const error of ['Lỗi của ô', null]) {
      update({ isSubmitting: true, children: fieldWith(null) });
      update({ children: fieldWith(error), generalError: null, notice: null });
      expect(notice()).toBeNull();
      expectSafe(isFocused(input), 'Tiêu điểm phải ở nguyên ô mẫu');
    }
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});

describe('FormModalShell: trả tiêu điểm khi hộp bị gỡ', () => {
  let media: MockMediaController;

  beforeEach(() => {
    media = mockMediaWidth(80);
  });

  afterEach(() => {
    media.restore();
  });

  interface HostProps {
    /** Khóa nút mở ngay khi đóng, như màn vừa lưu xong. */
    lockOnClose?: boolean;
    removeOnClose?: boolean;
    otherDialog?: boolean;
    /** Giữ khung trong cây và chỉ đổi `opened`. */
    keepShell?: boolean;
  }

  function Host({ lockOnClose, removeOnClose, otherDialog, keepShell = false }: HostProps) {
    const [step, setStep] = useState<'closed' | 'first' | 'second' | 'done' | 'removed'>('closed');
    const isOpen = step === 'first' || step === 'second';
    const isDone = step === 'done';
    return (
      <main>
        {isDone && removeOnClose ? null : (
          <button type="button" disabled={isDone && lockOnClose} onClick={() => setStep('first')}>
            Mở
          </button>
        )}
        <input aria-label="Ô ngoài" />
        <button type="button" onClick={() => setStep('second')}>
          Đổi hộp
        </button>
        <button type="button" onClick={() => setStep('removed')}>
          Gỡ khung
        </button>
        {isOpen || (keepShell && step !== 'removed') ? (
          <FormModalShell
            key={step === 'second' ? 'second' : 'first'}
            opened={isOpen}
            title="Hộp mẫu"
            isSubmitting={false}
            submitLabel="Lưu"
            cancelLabel="Hủy"
            onClose={() => setStep('done')}
            onSubmit={() => {}}
          >
            <input aria-label="Ô mẫu" />
          </FormModalShell>
        ) : null}
        {isDone && otherDialog ? <div role="dialog" aria-label="Hộp khác" /> : null}
      </main>
    );
  }

  const outer = (name: string) =>
    screen.getByRole<HTMLButtonElement>('button', { name, hidden: true });

  async function openHost(
    props: HostProps = {},
    wrap: (node: ReactNode) => ReactNode = (node) => node,
  ) {
    render(
      wrap(
        <MantineProvider env="test" theme={vpmTheme}>
          <Host {...props} />
        </MantineProvider>,
      ),
    );
    const opener = outer('Mở');
    opener.focus();
    fireEvent.click(opener);
    await focusEntersDialog();
    return opener;
  }

  const closeDialog = () => fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy' }));

  it.each([
    ['thường', (node: ReactNode) => node],
    ['StrictMode', (node: ReactNode) => <StrictMode>{node}</StrictMode>],
  ] as const)('KH-5: hộp bị gỡ thì tiêu điểm về nút mở (%s)', async (_mode, wrap) => {
    const opener = await openHost({}, wrap);
    closeDialog();
    expect(noDialog()).toBe(true);
    expectSafe(isFocused(opener), 'Đóng hộp thì tiêu điểm phải về nút mở');
  });

  it('KH-5: hộp này thay hộp kia trong cùng một lượt thì đóng hộp sau vẫn về nút mở ban đầu', async () => {
    const opener = await openHost();
    fireEvent.click(outer('Đổi hộp'));
    await focusEntersDialog();
    closeDialog();
    expectSafe(isFocused(opener), 'Đóng hộp sau thì tiêu điểm phải về nút mở ban đầu');
  });

  it('KH-5: khung còn trong cây và chỉ đổi `opened` thì để Mantine trả, khung không trả thêm', async () => {
    const opener = await openHost({ keepShell: true });
    const focus = vi.spyOn(opener, 'focus');
    closeDialog();
    expect(focus).not.toHaveBeenCalled();
    await waitForSafe(() => isFocused(opener), 'Mantine phải trả tiêu điểm về nút mở');
    expect(focus).toHaveBeenCalledTimes(1);

    // Hộp đã đóng từ trước, sau đó khung mới bị gỡ: không còn việc gì để trả.
    opener.blur();
    fireEvent.click(outer('Gỡ khung'));
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('KH-6: nút mở đang khóa lúc gỡ thì tiêu điểm về vùng nội dung chính, không có viền', async () => {
    await openHost({ lockOnClose: true });
    closeDialog();
    const main = screen.getByRole('main');
    expectSafe(isFocused(main), 'Nút mở bị khóa thì tiêu điểm phải ở vùng nội dung chính');
    expect(main.getAttribute('tabindex')).toBe('-1');
    expect(main.style.outlineStyle).toBe('none');
  });

  it('KH-7: người dùng đã sang chỗ khác thì không giành lại tiêu điểm', async () => {
    await openHost();
    const outside = screen.getByRole('textbox', { name: 'Ô ngoài', hidden: true });
    outside.focus();
    closeDialog();
    expectSafe(isFocused(outside), 'Tiêu điểm phải ở nguyên chỗ người dùng chọn');
  });

  it('KH-7: còn hộp khác đang mở thì không đưa tiêu điểm ra ngoài hộp đó', async () => {
    const opener = await openHost({ otherDialog: true });
    closeDialog();
    expect(screen.getByRole('dialog', { name: 'Hộp khác' })).toBeTruthy();
    expectSafe(!isFocused(opener), 'Còn hộp khác thì tiêu điểm không được về nút mở');
  });

  it('KH-7: nút mở không còn trong trang thì không làm gì', async () => {
    const opener = await openHost({ removeOnClose: true });
    // Nút đã rời trang thì `focus()` không có tác dụng, nên phải theo dõi chính lệnh gọi.
    const focus = vi.spyOn(opener, 'focus');
    closeDialog();
    expect(focus).not.toHaveBeenCalled();
    expectSafe(isFocused(document.body), 'Nút mở đã mất thì không được dời tiêu điểm');
  });
});

describe('FormModalShell: màn khách hàng thật', () => {
  setupCustomerTests();

  it('KH-8: sửa gặp 409 thì tiêu điểm tới cảnh báo, tải được bản mới, đóng hộp về nút Sửa', async () => {
    const api = mockCustomerApi();
    renderCustomers('/khach-hang/20');
    await waitForSafe(
      () => screen.queryByTestId('customer-info') !== null,
      'Khối thông tin phải hiện',
    );
    pageButton('Sửa thông tin').focus();
    await clickReady('Sửa thông tin');
    await focusEntersDialog();

    api.editElsewhere('customer', 20, { alias: 'K20 MỚI' });
    type('Địa chỉ đăng ký', 'Số 1 Đường Khác');
    fireEvent.click(saveButton());
    await waitForSafe(() => isFocused(notice()), 'Gặp 409 thì tiêu điểm phải ở vùng cảnh báo');

    const loadLatest = () =>
      within(notice()!).getByRole<HTMLButtonElement>('button', { name: 'Tải bản mới' });
    await waitForSafe(() => !loadLatest().disabled, 'Phải tải được bản mới');
    fireEvent.click(loadLatest());
    expectSafe(notice() === null, 'Tải bản mới xong thì vùng cảnh báo phải mất');
    expectSafe(field('Tên khác').value === 'K20 MỚI', 'Hộp phải theo bản mới');

    fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy' }));
    expect(noDialog()).toBe(true);
    expectSafe(isFocused(pageButton('Sửa thông tin')), 'Đóng hộp thì tiêu điểm phải về nút Sửa');
  });
});
