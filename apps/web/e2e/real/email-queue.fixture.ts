import type { Browser, Locator, Page as PwPage } from '@playwright/test';
import type { EmailListItemDto, Page } from '@vpm/shared';
import {
  expect,
  readJson,
  type RealSession,
  type SeedEmailsInput,
  type SeedEmailsResult,
} from './fixture';
import {
  createAndLoginRoleUser,
  createStationViaApi,
  type ApiCallFn,
  type LoginSessionFn,
} from './teams.fixture';
import {
  clickSafely,
  expectPath,
  expectState,
  expectText,
  safely,
  uniqueSuffix,
  waitModalReady,
} from './users.fixture';

/** Bốn thư mẫu vào hàng đợi: ba thư chưa có máy trong hệ thống, một thư không có bảng. */
export const QUEUE_MAIL = {
  toPick: 'sample-002-vtm-assigned.eml',
  toRerun: 'sample-003-vtm-assigned.eml',
  toIgnore: 'sample-004-vtm-assigned.eml',
  noTable: 'sample-006-device-no-table.eml',
} as const;
export type QueueMailName = keyof typeof QUEUE_MAIL;
/** Mã máy đọc được từ thư `toRerun`. */
export const RERUN_TERMINAL_NO = '00900003';

export type QueueTab = 'waiting' | 'handled';

export interface QueueDeps {
  browser: Browser;
  adminSession: RealSession;
  apiCall: ApiCallFn;
  loginSession: LoginSessionFn;
  seedEmails: (input: SeedEmailsInput) => Promise<SeedEmailsResult>;
}

/** Bốn thư chờ xử lý và các điều phối viên cùng một trạm. */
export async function setupQueue(
  { browser, adminSession, apiCall, loginSession, seedEmails }: QueueDeps,
  coordinators = 1,
) {
  const suffix = uniqueSuffix();
  const station = await createStationViaApi(apiCall, adminSession, {
    parent_id: null,
    name: `Trạm Hàng Đợi ${suffix}`,
    type: 'OPT',
    province: null,
    city: null,
    active: true,
  });
  const seeded = await seedEmails({ files: Object.values(QUEUE_MAIL), equipment: [] });
  const sessions: RealSession[] = [];
  for (let index = 1; index <= coordinators; index += 1) {
    const { session } = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `queue.coord.${index}.${suffix}`,
      full_name: `Điều Phối Hàng Đợi ${index} ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [station.id],
      all_stations: false,
    });
    sessions.push(session);
  }
  return {
    suffix,
    stationId: station.id,
    customerId: seeded.customer_id,
    sessions,
    idOf: (name: QueueMailName) => seeded.emails.find(({ file }) => file === QUEUE_MAIL[name])!.id,
  };
}

export async function listQueueViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  tab: QueueTab,
  page: number,
): Promise<Page<EmailListItemDto>> {
  const params = new URLSearchParams({
    handled: String(tab === 'handled'),
    page: String(page),
    page_size: '50',
  });
  const res = await apiCall(session, 'GET', `/emails/queue?${params.toString()}`);
  expect(res.status(), 'GET /emails/queue phải trả 200').toBe(200);
  return readJson<Page<EmailListItemDto>>(res, 'GET /emails/queue');
}

export const queueTab = (page: PwPage, tab: QueueTab) => page.getByTestId(`queue-tab-${tab}`);

export const expectTabCount = (page: PwPage, tab: QueueTab, count: number) =>
  expectText(
    queueTab(page, tab),
    `${tab === 'waiting' ? 'Chờ xử lý' : 'Đã sửa'} (${count})`,
    `Số thư ở thẻ ${tab}`,
  );

export async function openQueue(page: PwPage): Promise<void> {
  await page.goto('/hang-doi-thu');
  await expectText(page.getByRole('heading', { level: 1 }), 'Hàng đợi thư', 'Tiêu đề trang');
}

/** Tổng ở tên thẻ và id các dòng đang hiện. Bộ thư mẫu chỉ có một trang. */
export const readQueueRows = (page: PwPage, tab: QueueTab): Promise<Page<number>> =>
  safely(async () => {
    const text = await queueTab(page, tab).textContent({ timeout: 5_000 });
    const items = await page
      .locator('[data-testid^="email-row-"]')
      .evaluateAll((rows) =>
        rows.map((row) => Number(row.getAttribute('data-testid')?.replace('email-row-', ''))),
      );
    return { total: Number(/\((\d+)\)/.exec(text ?? '')?.[1] ?? Number.NaN), items };
  }, 'Không đọc được hàng đợi');

export async function openQueuedMail(page: PwPage, id: number): Promise<void> {
  await clickSafely(page.getByTestId(`email-row-${id}`).getByRole('button'), 'Chi tiết');
  await expectPath(page, `/hop-thu/${id}?tu=hang-doi`);
  await expectState(page.getByTestId('email-header'), 'visible', 'Đầu trang của thư');
}

export const actionButton = (page: PwPage, name: string): Locator =>
  page.getByTestId('email-actions').getByRole('button', { name, exact: true });

export async function openActionDialog(page: PwPage, name: string): Promise<Locator> {
  await clickSafely(actionButton(page, name), name);
  const dialog = page.getByRole('dialog');
  await waitModalReady(dialog);
  return dialog;
}

export async function backToQueue(page: PwPage): Promise<void> {
  await clickSafely(page.getByRole('button', { name: 'Về hàng đợi thư' }), 'Về hàng đợi thư');
  await expectPath(page, '/hang-doi-thu');
}
