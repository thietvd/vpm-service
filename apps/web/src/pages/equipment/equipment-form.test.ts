import { ApiRequestError } from '@vpm/api-client';
import type { EquipmentDetailDto } from '@vpm/shared';
import { createEquipmentSchema, updateEquipmentSchema } from '@vpm/shared';
import { describe, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { canonicalJson, makeContact } from '../../../test/helpers/customers';
import {
  biosCanary,
  makeEquipmentDetail,
  makeSensitiveDetail,
} from '../../../test/helpers/equipment-form';
import {
  buildContactsInput,
  buildEquipmentCreate,
  buildEquipmentUpdate,
  changeCustomer,
  draftFromEquipment,
  emptyEquipmentDraft,
  EQUIPMENT_FORM_FIELDS,
  hasSensitiveAccess,
  isContactsConflict,
  validateEquipmentDraft,
  type BiosDraft,
  type EquipmentDateField,
  type EquipmentDraft,
} from './equipment-form';

const PRICE_KEYS = ['list_price', 'sales_price', 'settlement_price', 'cost_price'] as const;

/** Đủ 25 ô thường, mỗi ô một giá trị khác nhau để bắt việc gán nhầm ô. */
const PLAIN = {
  serial_no: 'SN-A',
  terminal_no: '00017',
  equipment_type: 'I60XL',
  model: 'Model A',
  manufacturer: 'Hãng A',
  distributor: 'Nhà A',
  customer_id: 20,
  branch_id: 31,
  station_id: 2,
  equipment_status: 'IN_USE',
  service_status: 'IN_SERVICE',
  sla_level_id: 4,
  contract_no: 'HD-A',
  install_date: '2024-01-01',
  service_date: '2024-02-02',
  relocation_date: '2024-03-03',
  manufacture_date: '2023-04-04',
  ship_date: '2023-05-05',
  warranty_start: '2024-06-06',
  warranty_end: '2025-07-07',
  software_version: 'SW-1',
  firmware_version: 'FW-2',
  os: 'WIN10',
  os_version: 'OSV-3',
  note: 'Ghi chú A',
} as const satisfies Partial<EquipmentDetailDto>;

const PLAIN_KEYS = Object.keys(PLAIN);
const NO_BAD_DATES: ReadonlySet<EquipmentDateField> = new Set();

const same = (actual: unknown, expected: unknown) =>
  canonicalJson(actual) === canonicalJson(expected);

const sensitiveBase = () =>
  makeSensitiveDetail({ ...PLAIN, version: 7, has_bios_password: true, contacts: [] });

const withBios = (draft: EquipmentDraft, bios: BiosDraft | null): EquipmentDraft => ({
  ...draft,
  bios,
});

/** Nháp tạo máy đủ ba ô bắt buộc và S/N. */
function validCreateDraft(): EquipmentDraft {
  const empty = emptyEquipmentDraft(true);
  return {
    ...empty,
    text: { ...empty.text, serial_no: ' SN-B ' },
    codes: { ...empty.codes, equipment_type: 'I60XL' },
    refs: { ...empty.refs, customer_id: 20, station_id: 1 },
  };
}

describe('equipment-form (EQ-02)', () => {
  it('13-F1: danh sách ô đúng bằng khóa của lược đồ tạo máy trừ bốn khóa giá', () => {
    expectExactIdSet(
      EQUIPMENT_FORM_FIELDS,
      Object.keys(createEquipmentSchema.shape).filter(
        (key) => !(PRICE_KEYS as readonly string[]).includes(key),
      ),
      'Tên ô của hộp máy',
    );
    expectSafe(EQUIPMENT_FORM_FIELDS.length === 26, 'Phải có đúng 26 ô');
  });

  it('13-F2: sửa một ô thì thân sửa đủ 25 khóa, base_version của bản gốc, các ô khác giữ nguyên', () => {
    const base = sensitiveBase();
    const draft = draftFromEquipment(base, true);
    const input = buildEquipmentUpdate(
      { ...draft, text: { ...draft.text, note: ' Ghi chú B ' } },
      base,
    );
    expectSafe(input.base_version === 7, 'Phải mang phiên bản của bản gốc');
    expectExactIdSet(Object.keys(input), [...PLAIN_KEYS, 'base_version'], 'Khóa trong thân sửa');
    expectSafe(
      same(input, { ...PLAIN, note: 'Ghi chú B', base_version: 7 }),
      'Chỉ ô vừa sửa được đổi',
    );
    expectSafe(updateEquipmentSchema.safeParse(input).success, 'Lược đồ sửa phải nhận thân này');
  });

  it('13-F2 [Hồi quy]: DTO có bốn giá thì thân sửa và nháp vẫn không có khóa giá hay BIOS', () => {
    const base = sensitiveBase();
    const draft = draftFromEquipment(base, true);
    const input = buildEquipmentUpdate(draft, base);
    for (const key of [...PRICE_KEYS, 'bios_password']) {
      expectSafe(!Object.hasOwn(input, key), 'Thân sửa không được có khóa nhạy cảm');
    }
    const draftKeys = [draft, draft.text, draft.dates, draft.codes, draft.refs].flatMap((part) =>
      Object.keys(part),
    );
    expectSafe(
      PRICE_KEYS.every((key) => !draftKeys.includes(key)),
      'Nháp không được có khóa giá',
    );
  });

  it('13-F2: ô trống của bản gốc gửi null, không gửi chuỗi trống', () => {
    const empty = Object.fromEntries(
      PLAIN_KEYS.filter(
        (key) => !['serial_no', 'equipment_type', 'customer_id', 'station_id'].includes(key),
      ).map((key) => [key, null]),
    ) as Partial<EquipmentDetailDto>;
    const base = makeEquipmentDetail({ ...PLAIN, ...empty, version: 2 });
    const input = buildEquipmentUpdate(draftFromEquipment(base, false), base);
    expectSafe(same(input, { ...PLAIN, ...empty, base_version: 2 }), 'Ô trống phải gửi null');
  });

  it('13-F3: có quyền nhưng DTO không có khóa giá thì không được dùng phần BIOS', () => {
    const base = makeEquipmentDetail({ ...PLAIN, has_bios_password: true });
    expectSafe(!hasSensitiveAccess(true, base), 'Thiếu khóa giá là không được xem');
    const draft = draftFromEquipment(base, true);
    expectSafe(draft.bios === null, 'Nháp không được có phần BIOS');
    expectSafe(
      !Object.hasOwn(buildEquipmentUpdate(draft, base), 'bios_password'),
      'Thân sửa không được có khóa BIOS',
    );
  });

  it('13-F3: đủ khóa giá thì có quyền mới được dùng phần BIOS', () => {
    const base = sensitiveBase();
    expectSafe(hasSensitiveAccess(true, base), 'Đủ quyền, đủ khóa thì được xem');
    expectSafe(!hasSensitiveAccess(false, base), 'Thiếu quyền thì không được xem');
    expectSafe(draftFromEquipment(base, true).bios?.mode === 'keep', 'Mặc định là giữ nguyên');
    expectSafe(draftFromEquipment(base, false).bios === null, 'Thiếu quyền thì không có BIOS');
  });

  it('13-F3: hộp tạo chỉ có phần BIOS khi có quyền, trạng thái máy để trống', () => {
    expectSafe(emptyEquipmentDraft(true).bios?.mode === 'keep', 'Có quyền thì có phần BIOS');
    expectSafe(emptyEquipmentDraft(false).bios === null, 'Thiếu quyền thì không có phần BIOS');
    expectSafe(
      emptyEquipmentDraft(true).codes.equipment_status === null,
      'Không tự chọn trạng thái máy',
    );
  });

  it.each(PRICE_KEYS)('13-F4: DTO chỉ thiếu khóa %s thì coi như không được xem', (missing) => {
    const base = Object.fromEntries(
      Object.entries(sensitiveBase()).filter(([key]) => key !== missing),
    ) as unknown as EquipmentDetailDto;
    expectSafe(!hasSensitiveAccess(true, base), 'Thiếu một khóa giá là không được xem');
    expectSafe(draftFromEquipment(base, true).bios === null, 'Nháp không được có phần BIOS');
  });

  it('13-F5: BIOS giữ thì không có khóa, đặt thì gửi nguyên văn, xóa thì gửi null', () => {
    const base = sensitiveBase();
    const draft = draftFromEquipment(base, true);
    const secret = biosCanary();
    expectSafe(
      !Object.hasOwn(
        buildEquipmentUpdate(withBios(draft, { mode: 'keep' }), base),
        'bios_password',
      ),
      'Giữ nguyên thì không được gửi khóa',
    );
    expectSafe(
      buildEquipmentUpdate(withBios(draft, { mode: 'set', value: secret }), base).bios_password ===
        secret,
      'Đặt mới phải giữ khoảng trắng hai đầu',
    );
    expectSafe(
      buildEquipmentUpdate(withBios(draft, { mode: 'clear', confirmed: true }), base)
        .bios_password === null,
      'Xóa phải gửi null',
    );
  });

  it('13-F6: tạo máy không có khóa giá, khóa BIOS chỉ có khi đặt mới', () => {
    const draft = validCreateDraft();
    const secret = biosCanary();
    const kept = buildEquipmentCreate(draft);
    expectExactIdSet(Object.keys(kept), PLAIN_KEYS, 'Khóa trong thân tạo máy');
    expectSafe(kept.serial_no === 'SN-B' && kept.note === null, 'Ô chữ phải được chuẩn hóa');
    expectSafe(
      !Object.hasOwn(buildEquipmentCreate(withBios(draft, null)), 'bios_password'),
      'Không được dùng phần BIOS thì không gửi khóa',
    );
    expectSafe(
      buildEquipmentCreate(withBios(draft, { mode: 'set', value: secret })).bios_password ===
        secret,
      'Đặt mới phải gửi nguyên văn',
    );
  });

  it('13-F6: ô bắt buộc còn trống mà vẫn dựng thân thì ném lỗi lập trình', () => {
    const draft = validCreateDraft();
    const incomplete: EquipmentDraft[] = [
      { ...draft, codes: { ...draft.codes, equipment_type: null } },
      { ...draft, refs: { ...draft.refs, customer_id: null } },
      { ...draft, refs: { ...draft.refs, station_id: null } },
    ];
    for (const item of incomplete) {
      let didThrow = false;
      try {
        buildEquipmentCreate(item);
      } catch {
        didThrow = true;
      }
      expectSafe(didThrow, 'Thiếu ô bắt buộc thì không được dựng thân');
    }
  });

  it('13-F7: đổi khách thì bỏ chi nhánh', () => {
    const next = changeCustomer(draftFromEquipment(sensitiveBase(), true), 21);
    expectSafe(
      next.refs.customer_id === 21 && next.refs.branch_id === null,
      'Đổi khách phải bỏ chi nhánh cũ',
    );
    expectSafe(next.refs.station_id === 2 && next.refs.sla_level_id === 4, 'Ô khác phải giữ');
  });

  it('13-F7: chọn lại đúng khách cũ thì giữ chi nhánh', () => {
    const next = changeCustomer(draftFromEquipment(sensitiveBase(), true), 20);
    expectSafe(
      next.refs.customer_id === 20 && next.refs.branch_id === 31,
      'Cùng khách thì chi nhánh phải còn',
    );
  });

  it('13-F8: nhiều ô sai cùng lúc thì trả đủ mọi lỗi, đúng khóa', () => {
    const draft = validCreateDraft();
    const errors = validateEquipmentDraft(
      {
        ...draft,
        text: { ...draft.text, serial_no: '  ', terminal_no: 'x'.repeat(101) },
        codes: { ...draft.codes, equipment_type: null },
        refs: { ...draft.refs, customer_id: null, station_id: null },
      },
      'create',
      new Set<EquipmentDateField>(['install_date']),
    );
    expectSafe(errors.install_date === 'equipment-form:errors.dateInvalid', 'Ngày sai phải báo');
    for (const field of ['equipment_type', 'customer_id', 'station_id'] as const) {
      expectSafe(errors[field] === 'equipment-form:errors.required', 'Ô chưa chọn phải báo thiếu');
    }
    expectSafe(errors.serial_no === 'equipment-form:errors.required', 'S/N trống phải báo thiếu');
    expectSafe(errors.terminal_no === 'equipment-form:errors.tooLong', 'Mã quá dài phải báo');
    expectExactIdSet(
      Object.keys(errors),
      ['serial_no', 'terminal_no', 'equipment_type', 'customer_id', 'station_id', 'install_date'],
      'Các ô có lỗi',
    );
  });

  it.each([
    'serial_no',
    'terminal_no',
    'model',
    'manufacturer',
    'distributor',
    'contract_no',
    'software_version',
    'firmware_version',
    'os_version',
    'note',
  ] as const)('13-F8: ô chữ %s quá dài thì báo tooLong tại ô', (field) => {
    const draft = draftFromEquipment(sensitiveBase(), true);
    const errors = validateEquipmentDraft(
      { ...draft, text: { ...draft.text, [field]: 'x'.repeat(2001) } },
      'edit',
      NO_BAD_DATES,
    );
    expectSafe(same(errors, { [field]: 'equipment-form:errors.tooLong' }), 'Chỉ ô đó báo quá dài');
  });

  it('13-F8: ngày không có thật báo dateInvalid, bản gốc đủ ô thì không lỗi', () => {
    const draft = draftFromEquipment(sensitiveBase(), true);
    expectSafe(
      same(validateEquipmentDraft(draft, 'edit', NO_BAD_DATES), {}),
      'Bản gốc hợp lệ thì không được có lỗi',
    );
    const errors = validateEquipmentDraft(
      { ...draft, dates: { ...draft.dates, ship_date: '2024-02-31' } },
      'edit',
      NO_BAD_DATES,
    );
    expectSafe(
      same(errors, { ship_date: 'equipment-form:errors.dateInvalid' }),
      'Chỉ ô ngày đó báo sai',
    );
  });

  it('13-F8b: đặt mới mà để trống thì hộp tạo và hộp sửa có câu riêng', () => {
    const draft = withBios(draftFromEquipment(sensitiveBase(), true), { mode: 'set', value: '' });
    expectSafe(
      validateEquipmentDraft(draft, 'create', NO_BAD_DATES).bios_password ===
        'equipment-form:errors.biosRequiredCreate',
      'Hộp tạo phải nhắc chọn Không đặt',
    );
    expectSafe(
      validateEquipmentDraft(draft, 'edit', NO_BAD_DATES).bios_password ===
        'equipment-form:errors.biosRequired',
      'Hộp sửa phải nhắc chọn Giữ nguyên',
    );
  });

  it('13-F8b: mật khẩu toàn khoảng trắng hợp lệ', () => {
    const draft = withBios(draftFromEquipment(sensitiveBase(), true), {
      mode: 'set',
      value: '   ',
    });
    for (const kind of ['create', 'edit'] as const) {
      expectSafe(
        same(validateEquipmentDraft(draft, kind, NO_BAD_DATES), {}),
        'Khoảng trắng cũng là mật khẩu',
      );
    }
  });

  it.each([
    ['256 ký tự', { mode: 'set', value: 'x'.repeat(256) }, 'edit', undefined],
    ['257 ký tự', { mode: 'set', value: 'x'.repeat(257) }, 'edit', 'biosTooLong'],
    ['xóa chưa xác nhận', { mode: 'clear', confirmed: false }, 'edit', 'biosConfirm'],
    ['xóa đã xác nhận', { mode: 'clear', confirmed: true }, 'edit', undefined],
    ['xóa ở hộp tạo', { mode: 'clear', confirmed: true }, 'create', 'invalid'],
  ] as const)('13-F8b: BIOS %s', (_name, bios, kind, expected) => {
    const draft = withBios(draftFromEquipment(sensitiveBase(), true), bios);
    expectSafe(
      validateEquipmentDraft(draft, kind, NO_BAD_DATES).bios_password ===
        (expected === undefined ? undefined : `equipment-form:errors.${expected}`),
      'Lỗi của ô BIOS phải đúng',
    );
  });

  it('13-F9: base_contact_ids là tập id của bản gốc dù lựa chọn đã thêm và gỡ', () => {
    const base = makeEquipmentDetail({
      version: 7,
      contacts: [makeContact({ id: 53 }), makeContact({ id: 51 })],
    });
    const input = buildContactsInput([54, 51, 54], base);
    expectExactIdSet(input.base_contact_ids, [51, 53], 'Tập id lúc mở hộp', { ordered: true });
    expectExactIdSet(input.contact_ids, [51, 54], 'Tập id đang chọn', { ordered: true });
    expectExactIdSet(
      Object.keys(input),
      ['contact_ids', 'base_contact_ids'],
      'Khóa trong thân gắn liên hệ',
    );
  });

  it.each([
    ['409 STALE_VERSION', new ApiRequestError(409, 'STALE_VERSION', 'x'), true],
    ['422 CONTACT_NOT_OF_CUSTOMER', new ApiRequestError(422, 'CONTACT_NOT_OF_CUSTOMER', 'x'), true],
    ['409 CONFLICT', new ApiRequestError(409, 'CONFLICT', 'x'), false],
    ['422 khác', new ApiRequestError(422, 'EQUIPMENT_HAS_CONTACTS', 'x'), false],
    ['lỗi mạng', new TypeError('CONTACT_NOT_OF_CUSTOMER'), false],
    ['không có lỗi', null, false],
  ] as const)('13-F10: %s có phải xung đột của hộp liên hệ không', (_name, error, expected) => {
    expectSafe(isContactsConflict(error) === expected, 'Phân loại xung đột phải đúng');
  });
});
