import type { Page as PwPage } from '@playwright/test';
import type { EmailListItemDto, EmailSourceDto, Page } from '@vpm/shared';
import { expect, readJson, type RealSession, type SeedEmailsInput } from './fixture';
import type { ApiCallFn } from './teams.fixture';
import { expectState, expectText, safely } from './users.fixture';

/** Sáu thư mẫu, mỗi thư một tình huống trên màn. Chỉ hai thư đầu khớp máy. */
export const MAIL = {
  /** Có bảng tiền phải bị ẩn. */
  mine: 'sample-002-vtm-assigned.eml',
  otherStation: 'sample-003-vtm-assigned.eml',
  strangeStep: 'sample-013-vtm-opening.eml',
  noTable: 'sample-006-device-no-table.eml',
  skipped: 'sample-067-synth-re.eml',
  dmarcFail: 'sample-070-synth-dmarc-fail.eml',
} as const;
export type MailName = keyof typeof MAIL;

export const seedInput = (stationId: number, otherStationId: number): SeedEmailsInput => ({
  files: Object.values(MAIL),
  equipment: [
    { terminal_no: '00900002', station_id: stationId },
    { terminal_no: '00900003', station_id: otherStationId },
  ],
});

export async function listEmailsViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  page: number,
  filter: Readonly<Record<string, string>> = {},
): Promise<Page<EmailListItemDto>> {
  const params = new URLSearchParams({ ...filter, page: String(page), page_size: '50' });
  const res = await apiCall(session, 'GET', `/emails?${params.toString()}`);
  expect(res.status(), 'GET /emails phải trả 200').toBe(200);
  return readJson<Page<EmailListItemDto>>(res, 'GET /emails');
}

export async function getSourceViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  id: number,
): Promise<EmailSourceDto> {
  const res = await apiCall(session, 'GET', `/emails/${id}/source`);
  expect(res.status(), 'GET /emails/:id/source phải trả 200').toBe(200);
  return readJson<EmailSourceDto>(res, 'GET /emails/:id/source');
}

export async function openMailbox(page: PwPage, search = ''): Promise<void> {
  await page.goto(`/hop-thu${search}`);
  await expectText(page.getByRole('heading', { level: 1 }), 'Hộp thư', 'Tiêu đề trang');
  await expectState(page.getByTestId('mailbox-total'), 'visible', 'Tổng số thư');
}

/** Tổng và id các dòng đang hiện. Bộ thư mẫu chỉ có một trang. */
export async function readMailRows(page: PwPage): Promise<Page<number>> {
  await expectState(page.getByTestId('mailbox-total'), 'visible', 'Tổng số thư');
  return safely(async () => {
    const text = await page.getByTestId('mailbox-total').textContent({ timeout: 5_000 });
    const items = await page
      .locator('[data-testid^="email-row-"]')
      .evaluateAll((rows) =>
        rows.map((row) => Number(row.getAttribute('data-testid')?.replace('email-row-', ''))),
      );
    return { total: Number(/\d+/.exec(text ?? '')?.[0] ?? Number.NaN), items };
  }, 'Không đọc được danh sách thư');
}
