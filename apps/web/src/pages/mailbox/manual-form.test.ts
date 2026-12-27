import type { EmailDetailDto, EmailManualEditDto } from '@vpm/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import {
  draftFrom,
  EMPTY_MANUAL_DRAFT,
  MANUAL_FIELDS,
  toManualInput,
  type ManualDraft,
} from './manual-form';

const CAN_VIEW = { canViewEquipment: true };

const DEVICE = {
  id: 9,
  serial_no: 'SN-0009',
  terminal_no: '00900009',
  equipment_type: 'I60XL',
  station: { id: 1, name: 'Trạm Mẫu' },
};

const makeManual = (overrides: Partial<EmailManualEditDto> = {}): EmailManualEditDto => ({
  equipment: null,
  equipment_hidden: false,
  reference_no: null,
  fault_start_time: null,
  fault_description: null,
  tower: null,
  contact_name: null,
  contact_phone: null,
  edited_by: null,
  edited_at: '2026-12-20T10:00:00+07:00',
  ...overrides,
});

/** Hàm chỉ đọc `version` và `manual`. */
const mail = (manual: EmailManualEditDto | null = null, version = 3) =>
  ({ version, manual }) as EmailDetailDto;

const draft = (patch: Partial<ManualDraft> = {}): ManualDraft => ({
  ...EMPTY_MANUAL_DRAFT,
  ...patch,
});

const EMPTY_INPUT = {
  base_version: 3,
  equipment_id: null,
  reference_no: null,
  fault_start_time: null,
  fault_description: null,
  tower: null,
  contact_name: null,
  contact_phone: null,
};

function expectInput(result: unknown, patch: object, message: string) {
  expectSafeEqual(result, { ok: true, input: { ...EMPTY_INPUT, ...patch } }, message);
}

const errorsOf = (patch: Partial<ManualDraft>, email = mail()) => {
  const result = toManualInput(draft(patch), email, CAN_VIEW);
  return result.ok ? null : result.errors;
};

describe('manual-form (EM-02)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('T06-01: để trống hết thì gửi bảy null', () => {
    expectInput(toManualInput(draft(), mail(), CAN_VIEW), {}, 'Mọi ô trống phải là null');
  });

  it.each<[Partial<ManualDraft>, object]>([
    [{ equipment_id: 9 }, { equipment_id: 9 }],
    [{ reference_no: ' INC1 ' }, { reference_no: 'INC1' }],
    [{ fault_description: 'Lỗi mẫu\nDòng hai' }, { fault_description: 'Lỗi mẫu\nDòng hai' }],
    [{ tower: 'RIGHT' }, { tower: 'RIGHT' }],
    [{ contact_name: 'Liên Hệ Mẫu' }, { contact_name: 'Liên Hệ Mẫu' }],
    [{ contact_phone: '+84 900 000 001' }, { contact_phone: '0900000001' }],
  ])('T06-01: sửa một ô thì chỉ ô đó khác null (%#)', (patch, expected) => {
    expectInput(toManualInput(draft(patch), mail(), CAN_VIEW), expected, 'Chỉ ô đã sửa khác null');
  });

  it('ô chỉ có khoảng trắng coi như trống', () => {
    const blank = { reference_no: ' ', fault_description: '\n ', contact_name: '  ' };
    expectInput(
      toManualInput(draft({ ...blank, contact_phone: ' ' }), mail(), CAN_VIEW),
      {},
      'Khoảng trắng phải là null',
    );
  });

  it.each(['America/New_York', 'Asia/Ho_Chi_Minh', 'Pacific/Kiritimati', 'UTC'])(
    'T06-01: giờ lỗi 21/12/2026 09:00 gửi đúng +07:00 khi máy ở %s',
    (zone) => {
      vi.stubEnv('TZ', zone);
      expectInput(
        toManualInput(draft({ fault_start_time: '2026-12-21T09:00' }), mail(), CAN_VIEW),
        { fault_start_time: '2026-12-21T09:00:00+07:00' },
        'Giờ gửi không được theo múi giờ máy',
      );
      const saved = mail(makeManual({ fault_start_time: '2026-12-21T00:30:45+07:00' }));
      expectSafeEqual(
        draftFrom(saved).fault_start_time,
        '2026-12-21T00:30',
        'Giờ trong ô phải theo giờ Việt Nam',
      );
    },
  );

  it('không đụng tới ô giờ thì gửi lại đúng giá trị cũ, đổi thì theo giá trị mới, xóa thì null', () => {
    const saved = mail(makeManual({ fault_start_time: '2026-12-21T09:00:45+07:00' }));
    const kept = draftFrom(saved);
    expectInput(
      toManualInput(kept, saved, CAN_VIEW),
      { fault_start_time: '2026-12-21T09:00:45+07:00' },
      'Không được mất giây',
    );
    expectInput(
      toManualInput({ ...kept, fault_start_time: '2026-12-21T09:01' }, saved, CAN_VIEW),
      { fault_start_time: '2026-12-21T09:01:00+07:00' },
      'Phải theo giờ mới',
    );
    expectInput(
      toManualInput({ ...kept, fault_start_time: '' }, saved, CAN_VIEW),
      {},
      'Xóa ô giờ thì gửi null',
    );
  });

  it.each(['0000-12-21T09:00', '12026-12-21T09:00', '2026-02-30T09:00', '2025-02-29T09:00', 'abc'])(
    'giờ lỗi %s không dùng được thì báo ở ô giờ',
    (value) => {
      expect(errorsOf({ fault_start_time: value })).toEqual({
        fault_start_time: 'mailbox:actions.edit.errors.fault_start_time',
      });
    },
  );

  it.each(['0001-01-01T00:00', '9999-12-31T23:59', '2028-02-29T09:00'])(
    'giờ lỗi %s dùng được',
    (value) => {
      expectInput(
        toManualInput(draft({ fault_start_time: value }), mail(), CAN_VIEW),
        { fault_start_time: `${value}:00+07:00` },
        'Ngày có thật phải gửi được',
      );
    },
  );

  it.each<[keyof ManualDraft, string]>([
    ['contact_phone', '12345'],
    ['contact_phone', '0900-000-001'],
    ['reference_no', 'I'.repeat(61)],
    ['fault_description', 'a'.repeat(4001)],
    ['contact_name', 'a'.repeat(201)],
  ])('T06-01: %s sai thì báo đúng ô đó', (field, value) => {
    expect(errorsOf({ [field]: value })).toEqual({
      [field]: `mailbox:actions.edit.errors.${field}`,
    });
  });

  it('nhiều ô sai thì báo đủ từng ô', () => {
    expect(
      Object.keys(errorsOf({ contact_phone: '1', fault_start_time: 'x' }) ?? {}).sort(),
    ).toEqual(['contact_phone', 'fault_start_time']);
  });

  it('T06-01: thiếu quyền xem thiết bị thì gửi lại máy đang có, đủ quyền thì theo bản nháp', () => {
    const saved = mail(makeManual({ equipment: DEVICE }));
    const cleared = { ...draftFrom(saved), equipment_id: null };
    expectInput(
      toManualInput(cleared, saved, { canViewEquipment: false }),
      { equipment_id: 9 },
      'Thiếu quyền thì phải giữ máy cũ',
    );
    expectInput(toManualInput(cleared, saved, CAN_VIEW), {}, 'Đủ quyền thì bỏ được máy');
    expectInput(
      toManualInput(draft({ equipment_id: 77 }), mail(), { canViewEquipment: false }),
      {},
      'Thiếu quyền thì bỏ qua máy trong bản nháp',
    );
  });

  it('draftFrom: chưa sửa thì mọi ô trống, đã sửa thì theo bản sửa', () => {
    expectSafeEqual(draftFrom(mail()), EMPTY_MANUAL_DRAFT, 'Chưa sửa thì mọi ô phải trống');
    expect(Object.keys(EMPTY_MANUAL_DRAFT)).toEqual([...MANUAL_FIELDS]);
    expectSafeEqual(
      draftFrom(
        mail(
          makeManual({
            equipment: DEVICE,
            reference_no: 'INC2',
            fault_start_time: '2026-12-21T09:00:00+07:00',
            fault_description: 'Lỗi mẫu',
            tower: 'LEFT',
            contact_name: 'Liên Hệ Mẫu',
            contact_phone: '0900000001',
          }),
        ),
      ),
      {
        equipment_id: 9,
        reference_no: 'INC2',
        fault_start_time: '2026-12-21T09:00',
        fault_description: 'Lỗi mẫu',
        tower: 'LEFT',
        contact_name: 'Liên Hệ Mẫu',
        contact_phone: '0900000001',
      },
      'Bản nháp phải lấy đủ bản sửa',
    );
  });

  it('gửi phiên bản của bản gốc', () => {
    expectInput(toManualInput(draft(), mail(null, 8), CAN_VIEW), { base_version: 8 }, 'Phiên bản');
  });
});
