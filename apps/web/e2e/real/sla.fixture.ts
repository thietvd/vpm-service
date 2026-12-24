import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { APIResponse, BrowserContext, Locator, Page as PwPage } from '@playwright/test';
import type {
  AuditLogDto,
  Page,
  SlaConfigDto,
  SlaLevelDto,
  UserPreferenceDto,
  WorkCalendarDto,
} from '@vpm/shared';
import { expectAllTouchTargets, expectInViewport, expectSafe } from '../helpers';
import { expect, type RealSession } from './fixture';
import type { ApiCallFn } from './teams.fixture';

const ACTION_TIMEOUT = 15_000;

export const uniqueSuffix = () => randomBytes(3).toString('hex');

export const SLA_VIEWPORTS = [
  { width: 1440, height: 900, mobile: false },
  { width: 1280, height: 800, mobile: false },
  { width: 390, height: 844, mobile: true },
  { width: 360, height: 740, mobile: true },
] as const;

/** Bốn mức do migration 0009 tạo sẵn. */
export const SEED_LEVEL_NAMES = [
  'Service Level A',
  'Service Level B',
  'Service Level C',
  'Service Level D',
] as const;

export async function blankPages(context: BrowserContext): Promise<void> {
  for (const page of context.pages()) {
    if (!page.isClosed()) {
      await page.goto('about:blank').catch(() => {});
    }
  }
}

/** Thay lỗi gốc bằng thông điệp cố định, không giữ cause để tránh in dữ liệu thô. */
export async function safely<T>(action: () => Promise<T>, fixedMessage: string): Promise<T> {
  try {
    return await action();
  } catch {
    throw new Error(fixedMessage);
  }
}

export async function readJsonSafely<T>(res: APIResponse, label: string): Promise<T> {
  return safely(() => res.json() as Promise<T>, `Không đọc được JSON phản hồi: ${label}`);
}

export async function expectEventually(
  check: () => Promise<boolean>,
  fixedMessage: string,
): Promise<void> {
  await expect.poll(() => check().catch(() => false), { message: fixedMessage }).toBe(true);
}

const STATE_CHECKS = {
  visible: {
    check: async (locator: Locator) =>
      (await locator.count()) >= 1 && (await locator.first().isVisible()),
    text: 'phải hiển thị',
  },
  hidden: {
    check: async (locator: Locator) =>
      (await locator.count()) === 0 || !(await locator.first().isVisible()),
    text: 'phải ẩn',
  },
  enabled: { check: (locator: Locator) => locator.isEnabled(), text: 'phải dùng được' },
  disabled: { check: (locator: Locator) => locator.isDisabled(), text: 'phải bị khóa' },
  checked: { check: (locator: Locator) => locator.isChecked(), text: 'phải được chọn' },
  unchecked: {
    check: async (locator: Locator) => !(await locator.isChecked()),
    text: 'phải bỏ chọn',
  },
} as const;

export async function expectState(
  locator: Locator,
  state: keyof typeof STATE_CHECKS,
  label: string,
): Promise<void> {
  const { check, text } = STATE_CHECKS[state];
  await expectEventually(() => check(locator), `${label} ${text}`);
}

export async function expectCount(locator: Locator, count: number, label: string): Promise<void> {
  await expectEventually(
    async () => (await locator.count()) === count,
    `${label}: sai số lượng phần tử`,
  );
}

export async function expectInputValue(
  locator: Locator,
  expected: string,
  label: string,
): Promise<void> {
  await expectEventually(async () => {
    const val = await locator.inputValue({ timeout: ACTION_TIMEOUT });
    return val === expected;
  }, `${label}: sai giá trị ô nhập`);
}

export async function expectContainsText(
  locator: Locator,
  expected: string,
  label: string,
): Promise<void> {
  await expectEventually(async () => {
    const txt = (await locator.textContent({ timeout: ACTION_TIMEOUT })) ?? '';
    return txt.includes(expected);
  }, `${label}: thiếu nội dung mong đợi`);
}

export async function expectCellText(
  cell: Locator,
  expected: string,
  label: string,
): Promise<void> {
  await expectEventually(async () => {
    const txt = (await cell.textContent({ timeout: ACTION_TIMEOUT })) ?? '';
    return txt.trim() === expected;
  }, `${label}: sai nội dung ô`);
}

export async function expectAttr(
  locator: Locator,
  attr: string,
  expected: string,
  label: string,
): Promise<void> {
  await expectEventually(async () => {
    const val = await locator.getAttribute(attr, { timeout: ACTION_TIMEOUT });
    return val === expected;
  }, `${label}: sai thuộc tính ${attr}`);
}

export async function listSlaLevelsViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
): Promise<SlaLevelDto[]> {
  const res = await apiCall(session, 'GET', '/sla/levels');
  expectSafe(res.status() === 200, 'GET /sla/levels phải trả 200');
  return readJsonSafely<SlaLevelDto[]>(res, 'GET /sla/levels');
}

export async function getSlaConfigViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  customerId: number,
): Promise<SlaConfigDto> {
  const res = await apiCall(session, 'GET', `/customers/${customerId}/sla-config`);
  expectSafe(res.status() === 200, 'GET /customers/:id/sla-config phải trả 200');
  return readJsonSafely<SlaConfigDto>(res, 'GET /customers/:id/sla-config');
}

export async function getPreferenceViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  screenCode: string,
): Promise<UserPreferenceDto> {
  const res = await apiCall(session, 'GET', `/me/preferences?screen_code=${screenCode}`);
  expectSafe(res.status() === 200, 'GET /me/preferences phải trả 200');
  return readJsonSafely<UserPreferenceDto>(res, 'GET /me/preferences');
}

export async function listAuditByEntity(
  apiCall: ApiCallFn,
  session: RealSession,
  entity: string,
): Promise<AuditLogDto[]> {
  const res = await apiCall(session, 'GET', `/audit?entity=${entity}&page=1&page_size=200`);
  expectSafe(res.status() === 200, 'GET /audit phải trả 200');
  const page = await readJsonSafely<Page<AuditLogDto>>(res, 'GET /audit');
  return page.items;
}

/** Nhật ký của đúng một bản ghi (`entity`, `entity_id`), kiểm đã lấy đủ, không sót trang. */
export async function listAuditForRecord(
  apiCall: ApiCallFn,
  session: RealSession,
  entity: string,
  entityId: number,
): Promise<AuditLogDto[]> {
  const res = await apiCall(
    session,
    'GET',
    `/audit?entity=${entity}&entity_id=${entityId}&page=1&page_size=200`,
  );
  expectSafe(res.status() === 200, 'GET /audit theo bản ghi phải trả 200');
  const page = await readJsonSafely<Page<AuditLogDto>>(res, 'GET /audit theo bản ghi');
  expectSafe(
    page.total === page.items.length &&
      page.items.every((item) => item.entity === entity && item.entity_id === String(entityId)),
    'Nhật ký phải đủ một trang và đúng bản ghi',
  );
  return page.items;
}

export function levelSnapshotComparable(level: SlaLevelDto | undefined): string {
  if (!level) return 'missing';
  const pickCommit = (c: SlaLevelDto['commitments']['without_part']) =>
    c === null
      ? null
      : {
          with_part: c.with_part,
          response_hours: c.response_hours,
          handling_hours: c.handling_hours,
          tat_hours: c.tat_hours,
          early_arrival_warn_minutes: c.early_arrival_warn_minutes,
          version: c.version,
        };
  return JSON.stringify({
    id: level.id,
    name: level.name,
    active: level.active,
    without_part: pickCommit(level.commitments.without_part),
    with_part: pickCommit(level.commitments.with_part),
  });
}

export async function listCalendarsViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
): Promise<WorkCalendarDto[]> {
  const res = await apiCall(session, 'GET', '/sla/calendars');
  expectSafe(res.status() === 200, 'GET /sla/calendars phải trả 200');
  return readJsonSafely<WorkCalendarDto[]>(res, 'GET /sla/calendars');
}

export interface CalendarScopeIds {
  customer_id: number | null;
  station_id: number | null;
}

/** Bản mới nhất của đúng phạm vi. */
export async function getCalendarViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  scope: CalendarScopeIds,
): Promise<WorkCalendarDto> {
  const matches = (await listCalendarsViaApi(apiCall, session)).filter(
    (item) => item.customer_id === scope.customer_id && item.station_id === scope.station_id,
  );
  expectSafe(matches.length === 1, 'Mỗi phạm vi phải có đúng một lịch trong danh sách');
  return matches[0]!;
}

/** Lịch 08:00–17:00, thứ Bảy 08:00–12:00, Chủ nhật nghỉ, kèm danh sách ngày lễ. */
export async function createCalendarViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  scope: CalendarScopeIds,
  holidays: ReadonlyArray<{ date: string; name: string }> = [],
): Promise<WorkCalendarDto> {
  const res = await apiCall(session, 'POST', '/sla/calendars', {
    data: {
      ...scope,
      weekday_start: '08:00',
      weekday_end: '17:00',
      saturday_start: '08:00',
      saturday_end: '12:00',
      sunday_start: null,
      sunday_end: null,
      timezone: '+07:00',
      holidays,
    },
  });
  expectSafe(res.status() === 201, 'POST /sla/calendars phải trả 201');
  return readJsonSafely<WorkCalendarDto>(res, 'POST /sla/calendars');
}

/** Phần dữ liệu nghiệp vụ của lịch, so bằng một câu cố định. */
export function calendarComparable(calendar: WorkCalendarDto): string {
  return JSON.stringify({
    id: calendar.id,
    customer_id: calendar.customer_id,
    station_id: calendar.station_id,
    weekday: [calendar.weekday_start, calendar.weekday_end],
    saturday: [calendar.saturday_start, calendar.saturday_end],
    sunday: [calendar.sunday_start, calendar.sunday_end],
    version: calendar.version,
    effective_from: calendar.effective_from,
    holidays: calendar.holidays.map(({ date, name }) => [date, name]),
  });
}

export function calendarRow(page: PwPage, scope: CalendarScopeIds): Locator {
  return page.getByTestId(
    `sla-calendar-row-${scope.customer_id ?? '-'}:${scope.station_id ?? '-'}`,
  );
}

export async function openCalendarsPage(page: PwPage): Promise<void> {
  await page.goto('/lich-lam-viec');
  await calendarRow(page, { customer_id: null, station_id: null }).waitFor({
    state: 'visible',
    timeout: 20_000,
  });
}

/** Mở hộp sửa giờ hoặc ngày lễ từ đúng dòng của phạm vi. */
export async function openCalendarDialog(
  page: PwPage,
  scope: CalendarScopeIds,
  action: 'Sửa giờ làm' | 'Sửa ngày lễ' | 'Edit hours' | 'Edit holidays',
): Promise<Locator> {
  await calendarRow(page, scope)
    .getByRole('button', { name: new RegExp(action) })
    .click();
  const dialog = page.getByRole('dialog');
  await expectState(dialog.getByTestId('sla-calendar-editing'), 'visible', 'Hộp sửa lịch');
  return dialog;
}

export async function saveDialog(dialog: Locator, label: string, button = 'Lưu'): Promise<void> {
  await dialog.getByRole('button', { name: button, exact: true }).click();
  await expectState(dialog, 'hidden', label);
}

export async function fillHoliday(
  dialog: Locator,
  index: number,
  date: string,
  name: string,
): Promise<void> {
  await dialog.getByTestId(`sla-holiday-date-${index}`).fill(date);
  await dialog.getByTestId(`sla-holiday-name-${index}`).fill(name);
}

/** Hai phần của một mốc thời gian theo giờ +07:00: giá trị ô nhập và chữ hiển thị. */
export function vnMinuteAfterDays(days: number): { local: string; iso: string; shown: string } {
  const vn = new Date(Date.now() + days * 86_400_000 + 7 * 3_600_000).toISOString();
  const [date = '', time = ''] = vn.slice(0, 16).split('T');
  const [year, month, day] = date.split('-');
  return {
    local: `${date}T${time}`,
    iso: `${date}T${time}:00+07:00`,
    shown: `${day}/${month}/${year} ${time}`,
  };
}

export async function openSlaPage(page: PwPage): Promise<void> {
  await page.goto('/sla');
  await page.getByTestId('sla-level-create-btn').waitFor({ state: 'visible', timeout: 20_000 });
}

export async function setLocaleViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  locale: 'vi' | 'en',
): Promise<void> {
  const res = await apiCall(session, 'PUT', '/me', {
    data: {
      full_name: session.me.full_name,
      email: session.me.email,
      phone: session.me.phone,
      locale,
    },
  });
  expectSafe(res.status() === 200, 'PUT /me đổi ngôn ngữ phải trả 200');
}

export async function expectMobileInputFont(container: Locator): Promise<void> {
  const sizes = await safely(
    () =>
      container.evaluate((el) => {
        const inputs = Array.from(
          el.querySelectorAll<HTMLElement>('input:not([type="checkbox"]):not([type="radio"])'),
        );
        return inputs
          .filter((node) => {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          })
          .map((node) => parseFloat(getComputedStyle(node).fontSize || '0'));
      }),
    'Không đo được cỡ chữ ô nhập trên điện thoại',
  );
  expectSafe(
    sizes.every((sz) => sz >= 16),
    'Mọi ô nhập trên điện thoại phải có cỡ chữ từ 16px trở lên',
  );
}

/** Cỡ chữ nhãn của ô chọn (radio, checkbox) trên điện thoại, từ 16px trở lên. */
export async function expectMobileChoiceFont(container: Locator): Promise<void> {
  const sizes = await safely(
    () =>
      container.evaluate((el) =>
        Array.from(
          el.querySelectorAll<HTMLElement>('.mantine-Radio-label, .mantine-Checkbox-label'),
        )
          .filter((node) => {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          })
          .map((node) => parseFloat(getComputedStyle(node).fontSize || '0')),
      ),
    'Không đo được cỡ chữ nhãn ô chọn trên điện thoại',
  );
  expectSafe(
    sizes.length > 0 && sizes.every((sz) => sz >= 16),
    'Nhãn ô chọn trên điện thoại phải có cỡ chữ từ 16px trở lên',
  );
}

export async function touchTargetsSafely(container: Locator): Promise<void> {
  await expectAllTouchTargets(container);
}

export async function inViewportSafely(
  page: PwPage,
  locator: Locator,
  label: string,
): Promise<void> {
  await safely(async () => {
    await locator.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
    await expectInViewport(page, locator);
  }, `Phải nằm trọn trong màn hình: ${label}`);
}

export async function setViewportAndWaitLayout(
  page: PwPage,
  width: number,
  height: number,
): Promise<void> {
  await page.setViewportSize({ width, height });
  const isMobile = width < 768;
  await expectEventually(async () => {
    const padding = await page
      .getByRole('main')
      .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).paddingLeft));
    return isMobile ? padding < 40 : padding >= 240;
  }, 'Bố cục phải theo khổ màn hình');
}

export async function maybeCaptureSlaScreenshot(page: PwPage, fileName: string): Promise<void> {
  const dir = process.env['VPM_SLA_SCREENSHOT_DIR'];
  if (!dir) {
    return;
  }
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, fileName), fullPage: false });
}
