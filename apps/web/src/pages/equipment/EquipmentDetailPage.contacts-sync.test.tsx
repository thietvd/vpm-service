import type { EquipmentDetailDto } from '@vpm/shared';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  advanceClock,
  clickReady,
  dialog,
  field,
  hasFieldError,
  makeContact,
  noDialog,
  pageButton,
  saveButton,
  type,
} from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  choose,
  NOT_HANDLED,
  pageShows,
  refetchInBackground,
  settle,
  setupEquipmentTests,
} from '../../../test/helpers/equipment';
import {
  DETAIL_KEY,
  DETAIL_PATH,
  factOf,
  openDetailPage,
} from '../../../test/helpers/equipment-detail';
import { makeEquipmentDetail } from '../../../test/helpers/equipment-form';
import { waitForSafe } from '../../../test/helpers/safe-dom';

const EDIT = 'Sửa thiết bị';
const MANAGE = 'Gắn liên hệ';
const NOTE = 'Ghi chú';
const SEARCH = 'Tìm liên hệ';
const CONFLICT = 'Dữ liệu này vừa được thay đổi ở nơi khác';

/** X và Y là liên hệ của khách 20, B là liên hệ của khách 21. */
const X = makeContact();
const Y = makeContact({ id: 52, name: 'Liên Hệ Hai', mobile_phone: '0900000521' });
const B = makeContact({ id: 61, customer_id: 21, name: 'Liên Hệ B', mobile_phone: '0900000611' });
const customerContacts = [X, Y, B];

/** Máy sau khi người khác đổi sang khách 21. Máy phải hết liên hệ mới đổi được. */
const movedMachine = (overrides: Partial<EquipmentDetailDto> = {}) =>
  makeEquipmentDetail({
    customer_id: 21,
    customer: { id: 21, name: 'Khách Hai Mốt' },
    branch_id: null,
    branch: null,
    version: 2,
    ...overrides,
  });

const idsOf = (scope: HTMLElement, prefix: string) =>
  Array.from(scope.querySelectorAll(`[data-testid^="${prefix}"]`), (item) =>
    Number(item.getAttribute('data-testid')!.replace(prefix, '')),
  );
const selectedIds = () => idsOf(dialog(), 'contact-selected-');
const optionIds = () => idsOf(dialog(), 'contact-option-');
const panelIds = () => idsOf(screen.getByTestId('equipment-contacts'), 'equipment-contact-');

async function add(name: string): Promise<void> {
  const button = () => within(dialog()).queryByRole('button', { name: `Thêm liên hệ ${name}` });
  await waitForSafe(() => button() !== null, 'Hộp phải có liên hệ cần thêm');
  fireEvent.click(button()!);
}
const loadLatest = () =>
  within(dialog()).queryByRole<HTMLButtonElement>('button', { name: 'Tải bản mới' });
async function clickLoadLatest(): Promise<void> {
  await waitForSafe(() => loadLatest()?.disabled === false, 'Bản mới phải sẵn sàng');
  fireEvent.click(loadLatest()!);
}

describe('EQ-02, bất đồng bộ: hộp gắn liên hệ', () => {
  setupEquipmentTests();

  it('13-S3: người khác gắn X trước thì báo xung đột, tải bản mới rồi thêm Y thì lưu đủ cả hai', async () => {
    const { writes, setDetail } = await openDetailPage({ customerContacts });
    await clickReady(MANAGE);
    await add(Y.name);
    setDetail(makeEquipmentDetail({ contacts: [X] }));
    fireEvent.click(saveButton());

    await waitForSafe(() => pageShows(CONFLICT), 'Tập liên hệ đã khác phải báo xung đột');
    await waitForSafe(() => panelIds().join() === '51', 'Máy chủ phải còn đúng liên hệ X');
    expectSafe(writes().length === 1, 'Chỉ có một lệnh ghi, và đã bị từ chối');
    expectSafe(saveButton().disabled, 'Chưa tải bản mới thì chưa lưu được');

    await clickLoadLatest();
    expectExactIdSet(selectedIds(), [51], 'Danh sách đã gắn theo bản mới');
    await add(Y.name);
    fireEvent.click(saveButton());
    await settle();
    expectSafe(writes().length === 2, 'Phải gửi lại đúng một lần');
    expectExactIdSet(
      writes()[1]?.body['base_contact_ids'] as number[],
      [51],
      'Bản gốc của lần lưu sau',
    );
    expectExactIdSet(
      writes()[1]?.body['contact_ids'] as number[],
      [51, 52],
      'Liên hệ của lần lưu sau',
    );
    expectSafe(noDialog(), 'Lưu được thì hộp phải đóng');
    await waitForSafe(() => panelIds().length === 2, 'Trang phải hiện cả hai liên hệ');
    expectExactIdSet(panelIds(), [51, 52], 'Liên hệ của máy');
  });

  it('13-S4: [Hồi quy] người khác sửa ghi chú của máy thì vẫn lưu được liên hệ, ghi chú còn nguyên', async () => {
    const { writes, setDetail } = await openDetailPage({ customerContacts });
    await clickReady(MANAGE);
    await add(Y.name);
    setDetail(makeEquipmentDetail({ note: 'Của B', version: 2 }));
    fireEvent.click(saveButton());
    await settle();

    expectSafe(noDialog() && !pageShows(CONFLICT), 'Phải lưu được ngay, không xung đột');
    expectSafe(writes().length === 1, 'Chỉ được gửi một lệnh ghi');
    await waitForSafe(() => panelIds().join() === '52', 'Trang phải hiện liên hệ vừa gắn');
    expectSafe(factOf('equipment-basic', NOTE) === 'Của B', 'Ghi chú của người khác phải còn');
  });

  it('13-S5: [Hồi quy] GET nền về bản mới thì lựa chọn và tập gốc của hộp không đổi', async () => {
    const { writes, setDetail, queryClient } = await openDetailPage({ customerContacts });
    await clickReady(MANAGE);
    await add(Y.name);
    setDetail(makeEquipmentDetail({ contacts: [X] }));
    act(() => refetchInBackground(queryClient, DETAIL_KEY));
    await waitForSafe(() => panelIds().join() === '51', 'Trang phía sau phải hiện bản mới');

    expectExactIdSet(selectedIds(), [52], 'Lựa chọn trong hộp');
    fireEvent.click(saveButton());
    await settle();
    expectExactIdSet(
      writes()[0]?.body['base_contact_ids'] as number[],
      [],
      'Tập gốc phải là lúc mở hộp',
    );
  });

  it.each([
    ['máy chưa có liên hệ, chọn liên hệ của khách cũ', []],
    ['[Hồi quy] máy đang có liên hệ', [X]],
  ])(
    '13-S11: khách của máy vừa đổi, %s: báo xung đột, tải bản mới thì tìm theo khách mới',
    async (_name, contacts) => {
      const { writes, gets, setDetail } = await openDetailPage({
        details: [makeEquipmentDetail({ contacts })],
        customerContacts,
      });
      await clickReady(MANAGE);
      await add(Y.name);
      type(SEARCH, 'Liên Hệ');
      setDetail(movedMachine());
      const before = gets(DETAIL_PATH).length;
      fireEvent.click(saveButton());
      await waitForSafe(() => pageShows(CONFLICT), 'Khách đã đổi phải báo xung đột');
      await settle();
      expectSafe(gets(DETAIL_PATH).length === before + 1, 'Phải đọc bản mới đúng một lần');
      expectSafe(panelIds().length === 0, 'Không được ghi gì vào máy');

      await clickLoadLatest();
      await waitForSafe(() => optionIds().join() === '61', 'Phải tìm theo khách mới');
      expectSafe(selectedIds().length === 0, 'Lựa chọn của khách cũ phải bỏ');
      expectSafe(field(SEARCH).value === '', 'Ô tìm phải về trống');
      await add(B.name);
      fireEvent.click(saveButton());
      await waitForSafe(noDialog, 'Liên hệ của khách mới phải lưu được');
      expectExactIdSet(
        writes()[1]?.body['base_contact_ids'] as number[],
        [],
        'Tập gốc của bản mới',
      );
      expectExactIdSet(writes()[1]?.body['contact_ids'] as number[], [61], 'Liên hệ của khách mới');
    },
  );

  it('13-S18: đổi khách khi người khác vừa gắn liên hệ thì lỗi ở ô khách, chọn lại khách cũ thì lưu được', async () => {
    const { writes, setDetail } = await openDetailPage({ customerContacts });
    const pick = async (label: string, option: string) => {
      await waitForSafe(
        () => !within(dialog()).getByRole<HTMLInputElement>('combobox', { name: label }).disabled,
        'Ô chọn trong hộp phải mở',
      );
      choose(dialog(), label, option);
    };
    await clickReady(EDIT);
    type(NOTE, 'Của A');
    await pick('Khách hàng', 'Khách Hai Mốt');
    setDetail(makeEquipmentDetail({ contacts: [X] }));
    fireEvent.click(saveButton());
    await settle();

    expectSafe(
      hasFieldError('Khách hàng', 'Hãy gỡ các liên hệ của máy trước khi đổi khách hàng.'),
      'Lỗi phải nằm ở ô khách hàng',
    );
    expectSafe(!pageShows(CONFLICT), 'Đây không phải xung đột');
    expectSafe(field(NOTE).value === 'Của A', 'Nháp phải còn nguyên');
    expectSafe(panelIds().join() === '51', 'Khối liên hệ phải hiện liên hệ người khác vừa gắn');

    await pick('Khách hàng', 'Khách Hai Mươi');
    await pick('Chi nhánh', 'Nhánh Một');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Chọn lại khách cũ thì phải lưu được');
    const body = writes()[1]?.body;
    expectSafe(
      body?.['base_version'] === 1 && body['customer_id'] === 20 && body['branch_id'] === 31,
      'Lần lưu sau phải mang phiên bản lúc mở hộp, khách và chi nhánh cũ',
    );
  });

  it('13-S19: vừa lưu đổi khách, chi tiết chưa về thì nút gắn liên hệ khóa, về rồi thì tìm theo khách mới', async () => {
    const held = createDeferred<void>();
    let isHolding = false;
    const { gets } = await openDetailPage({
      customerContacts,
      handler: ({ method, path }, serve) => {
        if (path !== DETAIL_PATH) return NOT_HANDLED;
        if (method === 'PUT') isHolding = true;
        if (method !== 'GET' || !isHolding) return NOT_HANDLED;
        return held.promise.then(() => {
          advanceClock();
          return serve();
        });
      },
    });
    await clickReady(EDIT);
    await waitForSafe(
      () =>
        !within(dialog()).getByRole<HTMLInputElement>('combobox', { name: 'Khách hàng' }).disabled,
      'Ô khách hàng phải mở',
    );
    choose(dialog(), 'Khách hàng', 'Khách Hai Mốt');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Lưu xong hộp phải đóng');
    await settle();
    expectSafe(pageButton(MANAGE).disabled, 'Chi tiết chưa về thì nút gắn liên hệ phải khóa');

    held.resolve();
    await clickReady(MANAGE);
    await waitForSafe(() => optionIds().join() === '61', 'Hộp phải tìm liên hệ của khách mới');
    expectSafe(
      gets('/customers/21/contacts').length === 1 && gets('/customers/20/contacts').length === 0,
      'Chỉ được đọc liên hệ của khách mới',
    );
  });
});
