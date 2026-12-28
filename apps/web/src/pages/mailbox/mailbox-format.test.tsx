import {
  EMAIL_LAST_ERRORS,
  EMAIL_STATES,
  EQUIPMENT_LOOKUP_RESULTS,
  MANUAL_QUEUE_REASONS,
  SKIP_REASONS,
  TICKET_WARNING_FLAGS,
} from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  makeEmail,
  makeParsed,
  mockMailboxApi,
  pageShows,
  renderMailbox,
  setupMailboxTests,
  waitForDetail,
} from '../../../test/helpers/mailbox';
import i18n from '../../i18n';
import enLabels from '../../i18n/en/mailbox.json';
import viLabels from '../../i18n/vi/mailbox.json';
import { EM01_COLUMNS, EM02_COLUMNS } from './mailbox-columns';
import { codeLabel, waitText, type MailboxCodeGroup } from './mailbox-format';

/** Chép từ `Lifecycle` của `@vpm/email-parser`: web không nhập gói đó. */
const LIFECYCLES = [
  'TAO_MOI',
  'LOAI_LOI_CAN_DUYET',
  'CAP_NHAT_GUI_LAI',
  'BO_TRUNG',
  'TMS_ARRIVED',
  'TMS_PENDING_ARRIVAL',
  'DONG_TMS',
  'TMS_KHONG_KHOP',
  'GAN_CHO',
  'BUOC_TMS_LA',
  'KHONG_KHOP_MAU',
  'THIEU_TRUONG_BAT_BUOC',
];

const CODES: Record<MailboxCodeGroup, readonly string[]> = {
  states: EMAIL_STATES,
  reasons: [...SKIP_REASONS, ...MANUAL_QUEUE_REASONS],
  lifecycles: LIFECYCLES,
  equipmentFrom: ['MANUAL', 'MAIL', 'INCIDENT'],
  warningFlags: TICKET_WARNING_FLAGS,
  lastErrors: EMAIL_LAST_ERRORS,
  lookupResults: EQUIPMENT_LOOKUP_RESULTS,
  towers: ['LEFT', 'RIGHT'],
};
const GROUPS = Object.keys(CODES) as MailboxCodeGroup[];

/** Đường dẫn của mọi nhãn không phải chuỗi có nội dung. */
const blankLabels = (value: unknown, path = ''): string[] =>
  typeof value === 'object' && value !== null
    ? Object.entries(value).flatMap(([key, item]) => blankLabels(item, `${path}/${key}`))
    : typeof value === 'string' && value.trim() !== ''
      ? []
      : [path];

describe('T05-10: nhãn của hộp thư', () => {
  setupMailboxTests();

  it.each([
    ['vi', viLabels],
    ['en', enLabels],
  ] as const)('%s: mỗi mã có đúng một nhãn, không thiếu, không thừa', (locale, labels) => {
    const t = i18n.getFixedT(locale);
    expect(blankLabels(labels)).toEqual([]);
    for (const group of GROUPS) {
      expect(Object.keys(labels[group]).sort(), group).toEqual([...CODES[group]].sort());
      const shown = CODES[group].map((code) => codeLabel(t, group, code));
      expect(new Set(shown).size, group).toBe(shown.length);
      expect(
        shown.filter((label) => /[A-Z]_[A-Z]/.test(label) || label === labels.unknown),
        group,
      ).toEqual([]);
    }
    expect(Object.keys(labels.list.columns).sort()).toEqual(['subject', ...EM01_COLUMNS].sort());
    expect(Object.keys(labels.queue.columns).sort()).toEqual(['subject', ...EM02_COLUMNS].sort());
  });

  it.each([
    ['vi', 'Không rõ'],
    ['en', 'Unknown'],
  ])('%s: mã lạ hiện câu cố định', (locale, unknown) => {
    const t = i18n.getFixedT(locale);
    for (const code of ['MA_MOI', '', 'a.b', 'toString']) {
      expect(codeLabel(t, 'states', code)).toBe(unknown);
    }
  });

  it.each(['vi', 'en'])('%s: chi tiết thư không lộ mã thô và khóa dịch', async (locale) => {
    await i18n.changeLanguage(locale);
    mockMailboxApi({
      emails: [
        makeEmail({
          state: 'HANG_DOI_TAY',
          reason: 'KHONG_TIM_THAY_THIET_BI',
          lifecycle: 'NHANH_MOI',
          last_error: 'LOI_MOI',
          equipment_from: 'INCIDENT',
          parsed: makeParsed({
            match: { result: 'KHONG_CON_SU_DUNG', no_type: 2, reason: null },
            warning_flags: ['MAY_KHONG_CON_SU_DUNG'],
          }),
        }),
      ],
    });
    renderMailbox('/hop-thu/301');
    await waitForDetail();
    const text = document.body.textContent ?? '';
    expectSafe(!/[A-Z]{2,}_[A-Z]/.test(text), 'Không được hiện mã thô');
    expectSafe(!/mailbox:|detail\.|list\./.test(text), 'Không được hiện khóa dịch');
    expectSafe(pageShows(locale === 'vi' ? 'Không rõ' : 'Unknown'), 'Mã lạ phải hiện câu cố định');
  });
});

describe('T06-23: thời gian chờ', () => {
  const NOW = Date.parse('2026-12-20T15:00:00+07:00');
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  it.each([
    ['30 giây', 30_000, 'Dưới 1 phút', 'Under 1 minute'],
    ['giờ nhận ở tương lai', -5 * HOUR, 'Dưới 1 phút', 'Under 1 minute'],
    ['1 phút', MINUTE, '1 phút', '1 minute'],
    ['45 phút 59 giây', 46 * MINUTE - 1000, '45 phút', '45 minutes'],
    ['60 phút', HOUR, '1 giờ', '1 hour'],
    ['2 giờ 15 phút', 2 * HOUR + 15 * MINUTE, '2 giờ 15 phút', '2 hours 15 minutes'],
    ['23 giờ 59 phút', DAY - MINUTE, '23 giờ 59 phút', '23 hours 59 minutes'],
    ['24 giờ', DAY, '1 ngày', '1 day'],
    ['24 giờ 40 phút', DAY + 40 * MINUTE, '1 ngày', '1 day'],
    ['3 ngày 4 giờ', 3 * DAY + 4 * HOUR + 5 * MINUTE, '3 ngày 4 giờ', '3 days 4 hours'],
  ])('%s', (_label, waited, vi, en) => {
    const receivedAt = new Date(NOW - waited).toISOString();
    expect(waitText(i18n.getFixedT('vi'), receivedAt, NOW)).toBe(vi);
    expect(waitText(i18n.getFixedT('en'), receivedAt, NOW)).toBe(en);
  });
});
