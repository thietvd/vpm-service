import { act, fireEvent, within } from '@testing-library/react';
import { describe, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  clickReady,
  dialog,
  field,
  makeContact,
  noDialog,
  saveButton,
  type,
} from '../../../test/helpers/customers';
import {
  pageShows,
  refetchInBackground,
  settle,
  setupEquipmentTests,
} from '../../../test/helpers/equipment';
import { DETAIL_KEY, factOf, openDetailPage } from '../../../test/helpers/equipment-detail';
import { makeEquipmentDetail, makeSensitiveDetail } from '../../../test/helpers/equipment-form';
import { waitForSafe } from '../../../test/helpers/safe-dom';

const EDIT = 'Sửa thiết bị';
const NOTE = 'Ghi chú';
const CONFLICT = 'Dữ liệu này vừa được thay đổi ở nơi khác';

const pageNote = () => factOf('equipment-basic', NOTE);
const loadLatest = () =>
  within(dialog()).queryByRole<HTMLButtonElement>('button', { name: 'Tải bản mới' });
/** Chờ bản mới tải xong rồi bấm, vì nút khóa trong lúc GET đang chạy. */
async function clickLoadLatest(): Promise<void> {
  await waitForSafe(() => loadLatest()?.disabled === false, 'Bản mới phải sẵn sàng');
  fireEvent.click(loadLatest()!);
}

describe('EQ-02, bất đồng bộ: hai người cùng sửa máy', () => {
  setupEquipmentTests();

  it('13-S1: người khác lưu trước thì báo xung đột, tải bản mới rồi lưu lại mang phiên bản mới', async () => {
    const { writes, setDetail } = await openDetailPage();
    await clickReady(EDIT);
    type(NOTE, 'Của A');
    setDetail(makeEquipmentDetail({ note: 'Của B', version: 2 }));
    fireEvent.click(saveButton());

    await waitForSafe(() => pageShows(CONFLICT), 'Lệch phiên bản phải báo xung đột');
    expectSafe(field(NOTE).value === 'Của A', 'Chưa tải bản mới thì nháp phải còn');
    await waitForSafe(() => pageNote() === 'Của B', 'Máy chủ phải còn bản của B');
    expectSafe(saveButton().disabled, 'Chưa tải bản mới thì chưa lưu được');
    expectSafe(
      writes().length === 1 && writes()[0]?.body['base_version'] === 1,
      'Chỉ có một lệnh ghi, mang phiên bản lúc mở hộp',
    );

    await clickLoadLatest();
    expectSafe(field(NOTE).value === 'Của B', 'Nháp phải là bản mới');
    expectSafe(!pageShows(CONFLICT), 'Tải bản mới xong thì hết xung đột');
    type(NOTE, 'Của A lần hai');
    fireEvent.click(saveButton());
    await settle();
    expectSafe(
      writes().length === 2 && writes()[1]?.body['base_version'] === 2,
      'Lần lưu sau phải mang phiên bản mới',
    );
    expectSafe(noDialog(), 'Lưu được thì hộp phải đóng');
    await waitForSafe(() => pageNote() === 'Của A lần hai', 'Trang phải hiện bản vừa lưu');
  });

  it('13-S2: [Hồi quy] bản mới chỉ khác giá vẫn báo xung đột, không hiện giá, không ghi đè giá', async () => {
    const { writes, setDetail, queryClient } = await openDetailPage({
      details: [makeSensitiveDetail()],
    });
    await clickReady(EDIT);
    type(NOTE, 'Của A');
    setDetail(makeSensitiveDetail({ list_price: 918273645, version: 2 }));
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows(CONFLICT), 'Chỉ khác giá vẫn phải báo xung đột');

    await clickLoadLatest();
    const digits = (document.body.textContent ?? '').replace(/[.,\s]/g, '');
    expectSafe(!digits.includes('918273645'), 'Không được hiện số tiền');
    type(NOTE, 'Của A lần hai');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Tải bản mới rồi thì phải lưu được');
    await waitForSafe(() => pageNote() === 'Của A lần hai', 'Trang phải hiện bản vừa lưu');
    expectSafe(
      writes().every(({ body }) => !Object.keys(body).some((key) => key.endsWith('_price'))),
      'Lệnh ghi không được có khóa giá',
    );
    const cached = queryClient.getQueryData<{ list_price?: number }>(DETAIL_KEY);
    expectSafe(cached?.list_price === 918273645, 'Giá của B phải còn nguyên ở máy chủ');
  });

  it('13-S4: [Hồi quy] người khác gắn liên hệ thì vẫn lưu được máy, liên hệ còn nguyên', async () => {
    const { writes, setDetail } = await openDetailPage();
    await clickReady(EDIT);
    type(NOTE, 'Của A');
    setDetail(makeEquipmentDetail({ contacts: [makeContact()] }));
    fireEvent.click(saveButton());
    await settle();

    expectSafe(noDialog() && !pageShows(CONFLICT), 'Phải lưu được ngay, không xung đột');
    expectSafe(writes().length === 1, 'Chỉ được gửi một lệnh ghi');
    await waitForSafe(() => pageNote() === 'Của A', 'Trang phải hiện ghi chú vừa lưu');
    expectSafe(pageShows('Liên Hệ Một'), 'Liên hệ người khác gắn phải còn');
  });

  it('13-S5: [Hồi quy] GET nền về bản mới thì nháp và phiên bản gốc của hộp không đổi', async () => {
    const { writes, setDetail, queryClient } = await openDetailPage();
    await clickReady(EDIT);
    type('Model', 'Model của A');
    setDetail(makeEquipmentDetail({ note: 'Của B', version: 2 }));
    act(() => refetchInBackground(queryClient, DETAIL_KEY));
    await waitForSafe(() => pageNote() === 'Của B', 'Trang phía sau phải hiện bản mới');

    expectSafe(field('Model').value === 'Model của A', 'Nháp phải còn nguyên');
    expectSafe(field(NOTE).value === '', 'Bản mới không được tràn vào hộp');
    fireEvent.click(saveButton());
    await settle();
    expectSafe(
      writes()[0]?.body['base_version'] === 1,
      'Hộp phải gửi phiên bản lúc mở, không phải bản GET nền',
    );
  });
});
