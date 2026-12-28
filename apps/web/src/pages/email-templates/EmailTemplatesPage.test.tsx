import { fireEvent, screen } from '@testing-library/react';
import type { EmailTemplateDto, Permission } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  apiError,
  buttons,
  isFormShown,
  makeTemplate,
  mockTemplateApi,
  pageShows,
  renderTemplates,
  SENDER_ONE,
  SENDER_TWO,
  settle,
  setupTemplateTests,
  templateSession,
} from '../../../test/helpers/email-templates';
import { waitForSafe } from '../../../test/helpers/safe-dom';

const COORD: Permission[] = ['email.handle', 'customer.view', 'equipment.view', 'audit.view'];

const cells = (id: number) =>
  Array.from(
    screen.queryByTestId(`email-template-row-${id}`)?.querySelectorAll('td') ?? [],
    (cell) => cell.textContent,
  );
const waitForRow = (id: number) =>
  waitForSafe(() => cells(id).length > 0, 'Danh sách phải hiện mẫu');

describe('EmailTemplatesPage (EM-04)', () => {
  setupTemplateTests();

  it.each(['/mau-email', '/mau-email/7'])(
    'T07-01: thiếu email_template.manage thì %s gửi 0 yêu cầu',
    async (path) => {
      const { requests } = mockTemplateApi();
      renderTemplates(path, { session: templateSession(COORD) });
      await settle();
      expectSafe(requests.length === 0, 'Thiếu quyền thì không được gọi API');
    },
  );

  it('T07-01: chỉ có email_template.manage thì xem được danh sách, mở được chi tiết', async () => {
    const { requests } = mockTemplateApi();
    const { router } = renderTemplates('/mau-email');
    await waitForRow(7);
    expect(requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /emails/templates',
    ]);
    const [name, customer, senders, mode, version, updatedAt] = cells(7);
    // Lệch cột thì ô nào cũng có thể là địa chỉ người gửi, nên không in ô nào.
    expectSafe(
      name === 'Mẫu thử' && customer === 'Khách Hai Mươi' && mode === 'Chạy thử' && version === '3',
      'Phải hiện đúng tên, khách hàng, chế độ, phiên bản',
    );
    expectSafe(senders === `${SENDER_ONE}, ${SENDER_TWO}`, 'Phải hiện đủ người gửi');
    expectSafe(updatedAt?.includes('20/12/2026') === true, 'Phải hiện ngày cập nhật');

    fireEvent.click(buttons('Xem chi tiết mẫu Mẫu thử')[0]!);
    await waitForSafe(isFormShown, 'Phải mở chi tiết mẫu');
    expect(router().pathname).toBe('/mau-email/7');
  });

  it('mỗi chế độ hiện đúng nhãn, mã lạ hiện "Không rõ"', async () => {
    const modes = ['OFF', 'CHAY_THU', 'HO_TRO', 'TU_DONG', 'MA_LA'];
    mockTemplateApi({
      templates: modes.map((mode, index) =>
        makeTemplate({ id: index + 1, mode: mode as EmailTemplateDto['mode'] }),
      ),
    });
    renderTemplates('/mau-email');
    await waitForRow(1);
    const labels = ['Tắt', 'Chạy thử', 'Hỗ trợ', 'Tự động', 'Không rõ'];
    expect(labels.map((label, index) => cells(index + 1)[3] === label)).toEqual(
      labels.map(() => true),
    );
  });

  it('chưa có mẫu thì hướng dẫn liên hệ quản trị hệ thống', async () => {
    mockTemplateApi({ templates: [] });
    renderTemplates('/mau-email');
    await waitForSafe(
      () => pageShows('Quản trị hệ thống tạo mẫu lúc cài đặt'),
      'Phải hiện câu hướng dẫn',
    );
  });

  it('tải lỗi thì có nút thử lại, thử lại được thì hiện danh sách', async () => {
    let isBroken = true;
    mockTemplateApi({
      handler: (_request, serve) => {
        if (isBroken) throw apiError(500, 'INTERNAL_ERROR');
        return serve();
      },
    });
    renderTemplates('/mau-email');
    await waitForSafe(() => buttons('Thử lại').length === 1, 'Phải có nút thử lại');
    isBroken = false;
    fireEvent.click(buttons('Thử lại')[0]!);
    await waitForRow(7);
  });
});
