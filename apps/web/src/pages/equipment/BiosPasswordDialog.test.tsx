import { MantineProvider } from '@mantine/core';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { describe, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { dialog, RAW_CANARY } from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  apiError,
  equipmentSession,
  NOT_HANDLED,
  pageShows,
  settle,
  setupEquipmentTests,
} from '../../../test/helpers/equipment';
import {
  mockEquipmentDetailApi,
  type DetailMockOptions,
} from '../../../test/helpers/equipment-detail';
import { biosCanary } from '../../../test/helpers/equipment-form';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import i18n from '../../i18n';
import { vpmTheme } from '../../theme/theme';
import { BiosPasswordDialog } from './BiosPasswordDialog';

const BIOS_PATH = '/equipment/101/bios-password';
const LOGGED = 'Mỗi lần xem đều được ghi vào nhật ký.';
const NONE = 'Máy chưa đặt mật khẩu BIOS.';

function renderDialog(options: DetailMockOptions = {}) {
  const { gets } = mockEquipmentDetailApi(options);
  const session = equipmentSession(['equipment.view', 'equipment.view_sensitive']);
  const Wrapper = session.createWrapper(createTestQueryClient());
  const node = (equipmentId: number) => (
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Wrapper>
          <BiosPasswordDialog equipmentId={equipmentId} onClose={() => {}} />
        </Wrapper>
      </MantineProvider>
    </I18nextProvider>
  );
  const view = render(node(101));
  return {
    session,
    reads: () => gets(BIOS_PATH).length,
    showMachine: (id: number) => view.rerender(node(id)),
  };
}

const button = (name: string) => within(dialog()).getByRole<HTMLButtonElement>('button', { name });
const hasButton = (name: string) =>
  within(dialog()).queryAllByRole('button', { name }).length === 1;
const shownPassword = () => screen.queryByTestId('bios-password')?.textContent ?? null;

describe('BiosPasswordDialog', () => {
  setupEquipmentTests();

  it('13-B1: mở hộp chưa đọc mật khẩu, có câu báo ghi nhật ký', async () => {
    const { reads } = renderDialog({ bios: biosCanary() });
    await settle();

    expectSafe(reads() === 0, 'Mở hộp không được đọc mật khẩu');
    expectSafe(pageShows(LOGGED), 'Hộp phải báo mỗi lần xem được ghi nhật ký');

    await act(() => i18n.changeLanguage('en'));
    expectSafe(pageShows('Every view is recorded in the log.'), 'Câu báo phải có bản tiếng Anh');
    expectSafe(hasButton('Reveal password'), 'Nút hiện mật khẩu phải có bản tiếng Anh');
  });

  it('13-B1: bấm hai lần liền nhau chỉ đọc một lần', async () => {
    const { reads } = renderDialog({ bios: biosCanary() });
    const reveal = button('Hiện mật khẩu');

    act(() => {
      reveal.click();
      reveal.click();
    });
    await settle();

    expectSafe(reads() === 1, 'Bấm hai lần phải đọc đúng một lần');
  });

  it('13-B1: phiên chưa sẵn sàng thì bấm không đọc, sẵn sàng lại thì bấm được', async () => {
    const { session, reads } = renderDialog({ bios: null });
    act(() => session.update({ isRevalidating: true }));

    fireEvent.click(button('Hiện mật khẩu'));
    await settle();
    expectSafe(reads() === 0, 'Phiên chưa sẵn sàng không được đọc mật khẩu');

    act(() => session.update({ isRevalidating: false }));
    expectSafe(
      hasButton('Hiện mật khẩu') && !button('Hiện mật khẩu').disabled,
      'Phiên sẵn sàng lại thì nút phải bấm được',
    );
    fireEvent.click(button('Hiện mật khẩu'));
    await waitForSafe(() => pageShows(NONE), 'Lần bấm sau phải đọc được');
  });

  it('13-B2: máy chưa đặt mật khẩu thì hiện câu riêng', async () => {
    renderDialog({ bios: null });
    fireEvent.click(button('Hiện mật khẩu'));

    await waitForSafe(() => pageShows(NONE), 'Phải báo máy chưa đặt mật khẩu');
    expectSafe(shownPassword() === null, 'Không được dựng ô mật khẩu khi chưa đặt');

    await act(() => i18n.changeLanguage('en'));
    expectSafe(pageShows('No BIOS password is set.'), 'Câu chưa đặt phải có bản tiếng Anh');
  });

  it('13-B2: mật khẩu hiện nguyên văn, giữ khoảng trắng hai đầu', async () => {
    const canary = biosCanary();
    renderDialog({ bios: canary });
    fireEvent.click(button('Hiện mật khẩu'));

    await waitForSafe(() => shownPassword() === canary, 'Mật khẩu phải hiện nguyên văn');
    expectSafe(
      screen.getByTestId('bios-password').style.whiteSpace === 'pre-wrap',
      'Khoảng trắng phải được giữ khi hiện',
    );
    expectSafe(!pageShows(NONE), 'Đã có mật khẩu thì không báo chưa đặt');
    expectSafe(!hasButton('Hiện mật khẩu'), 'Đã hiện thì không còn nút hiện');
  });

  it('13-B2: hộp chỉ có một nút tên "Đóng", đọc xong thì tiêu điểm về nút đó', async () => {
    const canary = biosCanary();
    renderDialog({ bios: canary });
    expectSafe(hasButton('Đóng'), 'Hộp chỉ được có một nút tên "Đóng"');
    // Mở hộp thì Mantine đặt tiêu điểm trễ một nhịp, chờ xong mới dời sang nút hiện.
    await waitForSafe(() => document.activeElement === button('Đóng'), 'Hộp phải nhận tiêu điểm');
    button('Hiện mật khẩu').focus();
    expectSafe(document.activeElement === button('Hiện mật khẩu'), 'Tiêu điểm phải ở nút hiện');
    fireEvent.click(button('Hiện mật khẩu'));

    await waitForSafe(() => shownPassword() === canary, 'Mật khẩu phải hiện nguyên văn');
    // Tiêu điểm dời trong effect, chạy sau khi mật khẩu đã hiện.
    await waitForSafe(
      () => document.activeElement === button('Đóng'),
      'Tiêu điểm phải ở lại trong hộp',
    );
  });

  it('13-B2: đổi sang máy khác thì mật khẩu đang hiện mất, bản về muộn cũng không hiện', async () => {
    const canary = biosCanary();
    const held = createDeferred<void>();
    let isHolding = false;
    const { reads, showMachine } = renderDialog({
      handler: ({ path }) => {
        if (path !== BIOS_PATH) return NOT_HANDLED;
        const answer = { bios_password: canary };
        return isHolding ? held.promise.then(() => answer) : answer;
      },
    });
    fireEvent.click(button('Hiện mật khẩu'));
    await waitForSafe(() => shownPassword() === canary, 'Mật khẩu phải hiện nguyên văn');
    showMachine(102);
    expectSafe(shownPassword() === null, 'Đổi máy thì mật khẩu đang hiện phải mất');

    showMachine(101);
    isHolding = true;
    fireEvent.click(button('Hiện mật khẩu'));
    await waitForSafe(() => reads() === 2, 'Phải đang đọc mật khẩu');
    showMachine(102);
    held.resolve();
    await settle();
    expectSafe(shownPassword() === null, 'Bản về muộn không được hiện ở máy khác');
    expectSafe(hasButton('Hiện mật khẩu'), 'Máy mới phải ở trạng thái chưa đọc');
  });

  it.each([
    [403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này.'],
    [404, 'NOT_FOUND', 'Không tìm thấy dữ liệu yêu cầu.'],
    [429, 'RATE_LIMITED', 'Bạn thao tác quá nhanh. Vui lòng chờ một lát rồi thử lại.'],
    [500, 'INTERNAL_ERROR', 'Máy chủ gặp sự cố. Vui lòng thử lại sau.'],
  ])('13-B4: lỗi %i hiện trong hộp, thử lại được', async (status, code, message) => {
    const canary = biosCanary();
    let isFailing = true;
    const { reads } = renderDialog({
      bios: canary,
      handler: ({ path }) => {
        if (path === BIOS_PATH && isFailing) throw apiError(status, code);
        return NOT_HANDLED;
      },
    });
    fireEvent.click(button('Hiện mật khẩu'));

    await waitForSafe(
      () => within(dialog()).queryByRole('alert')?.textContent === message,
      'Hộp phải hiện đúng câu lỗi',
    );
    expectSafe(!pageShows(RAW_CANARY), 'Không được hiện lời lỗi gốc của máy chủ');
    expectSafe(hasButton('Thử lại'), 'Lỗi thì phải có nút thử lại');
    expectSafe(reads() === 1, 'Lỗi thì không tự đọc lại');

    isFailing = false;
    fireEvent.click(button('Thử lại'));
    await waitForSafe(() => shownPassword() === canary, 'Thử lại phải hiện được mật khẩu');
    expectSafe(reads() === 2, 'Thử lại phải đọc đúng một lần nữa');
    expectSafe(
      within(dialog()).queryByRole('alert') === null,
      'Đọc được rồi thì không còn câu lỗi',
    );
  });
});
