import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { canonicalJson } from '../../../test/helpers/customers';
import {
  makeTemplate,
  SENDER_ONE,
  SENDER_TWO,
  UNCHANGED_INPUT,
} from '../../../test/helpers/email-templates';
import {
  buildTemplateInput,
  checkDayRange,
  isTemplateDirty,
  templateDraftFrom,
  validateTemplateDraft,
  type TemplateDraft,
} from './template-form';

const BASE = makeTemplate();
const ERROR = 'mailbox:templates.errors';

const draftWith = (patch: Partial<TemplateDraft> = {}): TemplateDraft => ({
  ...templateDraftFrom(BASE),
  ...patch,
});
const withColumns = (patch: Partial<TemplateDraft['columns']>) =>
  draftWith({ columns: { ...templateDraftFrom(BASE).columns, ...patch } });

describe('template-form (EM-04)', () => {
  it('T07-02: nháp chưa sửa dựng ra đúng thân PUT, không có regex', () => {
    const input = buildTemplateInput(draftWith(), BASE);
    expectSafe(canonicalJson(input) === canonicalJson(UNCHANGED_INPUT), 'Thân PUT phải đúng');
  });

  it('T07-02: chữ hoa của người gửi và khoảng trắng hai đầu được chuẩn hóa như máy chủ', () => {
    const input = buildTemplateInput(
      draftWith({ name: '  Mẫu thử ', senders: [` ${SENDER_ONE.toUpperCase()} `, SENDER_TWO] }),
      BASE,
    );
    expectSafe(canonicalJson(input) === canonicalJson(UNCHANGED_INPUT), 'Thân PUT phải đúng');
  });

  it.each([
    ['không sửa', draftWith(), false],
    ['chỉ thêm khoảng trắng', draftWith({ name: ' Mẫu thử ' }), false],
    ['đổi tên', draftWith({ name: 'Tên khác' }), true],
    ['đổi hoa thường của tên cột', withColumns({ step: 'cột bước' }), true],
    ['thêm dòng người gửi trống', draftWith({ senders: [SENDER_ONE, SENDER_TWO, ''] }), true],
    ['đổi thứ tự người gửi', draftWith({ senders: [SENDER_TWO, SENDER_ONE] }), true],
    ['tắt DMARC', draftWith({ require_dmarc_pass: false }), true],
    ['xóa số giờ', draftWith({ repeat_window_hours: '' }), true],
  ])('có thay đổi hay không: %s', (_name, draft, expected) => {
    expect(isTemplateDirty(draft, BASE)).toBe(expected);
  });

  it.each<[string, TemplateDraft, Record<string, string>]>([
    ['hợp lệ', draftWith(), {}],
    ['tên trống', draftWith({ name: '  ' }), { name: 'required' }],
    ['tên 101 ký tự', draftWith({ name: 'a'.repeat(101) }), { name: 'nameTooLong' }],
    ['tên 100 ký tự', draftWith({ name: 'a'.repeat(100) }), {}],
    ['cột trống', withColumns({ tower: ' ' }), { 'columns.tower': 'required' }],
    ['cột 61 ký tự', withColumns({ tower: 'a'.repeat(61) }), { 'columns.tower': 'columnTooLong' }],
    [
      'hai cột khác hoa thường',
      withColumns({ step: 'CỘT THÁP' }),
      { 'columns.step': 'columnDuplicate', 'columns.tower': 'columnDuplicate' },
    ],
    [
      'hai cột khác khoảng trắng',
      withColumns({ step: 'Cột   Tháp' }),
      { 'columns.step': 'columnDuplicate', 'columns.tower': 'columnDuplicate' },
    ],
    ['không còn người gửi nào', draftWith({ senders: [' '] }), { senders: 'senderRequired' }],
    [
      'một dòng người gửi trống',
      draftWith({ senders: [SENDER_ONE, ''] }),
      { 'senders.1': 'senderBlank' },
    ],
    [
      'người gửi sai định dạng',
      draftWith({ senders: [SENDER_ONE, 'khong-phai-email'] }),
      { 'senders.1': 'senderInvalid' },
    ],
    [
      'người gửi trùng, khác hoa thường',
      draftWith({ senders: [SENDER_ONE, SENDER_TWO, ` ${SENDER_ONE.toUpperCase()}`] }),
      { 'senders.0': 'senderDuplicate', 'senders.2': 'senderDuplicate' },
    ],
    ...([0, 169, 1.5, ''] as const).map(
      (hours): [string, TemplateDraft, Record<string, string>] => [
        `khoảng lặp "${hours}"`,
        draftWith({ repeat_window_hours: hours }),
        { repeat_window_hours: 'hours' },
      ],
    ),
    ['khoảng lặp 168', draftWith({ repeat_window_hours: 168 }), {}],
  ])('T07-03: %s', (_name, draft, expected) => {
    expect(validateTemplateDraft(draft, BASE)).toEqual(
      Object.fromEntries(Object.entries(expected).map(([key, code]) => [key, `${ERROR}.${code}`])),
    );
    expect(buildTemplateInput(draft, BASE) === null).toBe(Object.keys(expected).length > 0);
  });

  it('T07-03: điều chỉ schema chặn thì vẫn có lỗi, không im lặng', () => {
    const senders = Array.from({ length: 21 }, (_, index) => `gui.${index}@example.com`);
    expect(Object.keys(validateTemplateDraft(draftWith({ senders }), BASE))).toHaveLength(1);
  });

  it.each([
    ['trống cả hai', '', '', { from: 'dateRequired', to: 'dateRequired' }],
    ['thiếu đến ngày', '2026-12-01', '', { to: 'dateRequired' }],
    ['ngày không có thật', '2026-02-30', '2026-12-01', { from: 'dateInvalid' }],
    ['ngược thứ tự', '2026-12-02', '2026-12-01', { to: 'dateOrder' }],
    // 2025-12-27 đến 2026-12-27 là 366 ngày, tính cả ngày cuối.
    ['367 ngày', '2025-12-26', '2026-12-27', { to: 'dateTooLong' }],
  ])('khoảng ngày: %s', (_name, from, to, expected) => {
    expect(checkDayRange({ from, to })).toEqual({
      ok: false,
      errors: Object.fromEntries(
        Object.entries(expected).map(([key, code]) => [key, `${ERROR}.${code}`]),
      ),
    });
  });

  it.each([
    ['một ngày', '2026-12-27', '2026-12-27'],
    ['đúng 366 ngày', '2025-12-27', '2026-12-27'],
  ])('khoảng ngày: %s thì hợp lệ', (_name, from, to) => {
    expect(checkDayRange({ from, to })).toEqual({ ok: true, input: { from, to } });
  });
});
