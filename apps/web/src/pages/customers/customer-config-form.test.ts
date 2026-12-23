import type { CustomerConfigDto } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  buildConfigInput,
  configErrorFields,
  draftFromConfig,
  emptyEmailRow,
  emptyRuleRow,
  isConfigDirty,
  validateConfigDraft,
  type ConfigDraft,
} from './customer-config-form';

const EVENT_KEYS = ['NEW', 'ASSIGN', 'PAUSE', 'ARRIVED', 'SOLVING', 'SOLVED', 'APPROVAL'] as const;

function makeConfig(overrides: Partial<CustomerConfigDto> = {}): CustomerConfigDto {
  return {
    bank_notify_config: {
      to: ['nhan.1@example.com', 'nhan.2@example.com'],
      cc: ['gui.1@example.com', 'gui.2@example.com'],
      events: {
        NEW: true,
        ASSIGN: false,
        PAUSE: true,
        ARRIVED: false,
        SOLVING: false,
        SOLVED: true,
        APPROVAL: false,
      },
    },
    d10_review_rules: [
      { match: 'prefix', pattern: 'Mẫu đầu' },
      { match: 'contains', pattern: 'Mẫu giữa' },
    ],
    is_default: false,
    version: 6,
    ...overrides,
  };
}

const same = (actual: unknown, expected: unknown) =>
  JSON.stringify(actual) === JSON.stringify(expected);

const emails = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    ...emptyEmailRow(),
    value: `nhan.${index}@example.com`,
  }));

const edit = (patch: (draft: ConfigDraft) => Partial<ConfigDraft>): ConfigDraft => {
  const draft = draftFromConfig(makeConfig());
  return { ...draft, ...patch(draft) };
};

describe('customer-config-form (CU-02)', () => {
  it('10-F1.9: đầu vào cấu hình giữ thứ tự, đủ bảy cờ, không có rowId', () => {
    const base = makeConfig();
    const input = buildConfigInput(draftFromConfig(base), base);
    expectSafe(
      same(input, {
        bank_notify_config: {
          to: ['nhan.1@example.com', 'nhan.2@example.com'],
          cc: ['gui.1@example.com', 'gui.2@example.com'],
          events: {
            NEW: true,
            ASSIGN: false,
            PAUSE: true,
            ARRIVED: false,
            SOLVING: false,
            SOLVED: true,
            APPROVAL: false,
          },
        },
        d10_review_rules: [
          { match: 'prefix', pattern: 'Mẫu đầu' },
          { match: 'contains', pattern: 'Mẫu giữa' },
        ],
        base_version: 6,
      }),
      'Đầu vào phải đúng giá trị, đúng thứ tự, không thừa khóa',
    );
  });

  it('10-F1.10: dòng trống vẫn nằm trong đầu vào, không tự bỏ', () => {
    const draft = edit(({ to }) => ({ to: [to[0]!, emptyEmailRow(), to[1]!] }));
    expectSafe(
      same(buildConfigInput(draft, makeConfig()).bank_notify_config.to, [
        'nhan.1@example.com',
        '',
        'nhan.2@example.com',
      ]),
      'Phải giữ nguyên số dòng và thứ tự',
    );
  });

  it('10-F1.11: mỗi dòng của nháp có rowId riêng', () => {
    const { to, cc, rules } = draftFromConfig(makeConfig());
    const ids = [...to, ...cc, ...rules, emptyEmailRow(), emptyRuleRow()].map((row) => row.rowId);
    expect(new Set(ids).size).toBe(8);
  });

  it.each([
    ['đã lưu', 9],
    ['chưa lưu', null],
  ] as const)('10-F3.7: cấu hình %s gửi base_version của bản gốc', (_label, version) => {
    const base = makeConfig({ version, is_default: version === null });
    const input = buildConfigInput(draftFromConfig(base), base);
    expectSafe(
      Object.hasOwn(input, 'base_version') && input.base_version === version,
      'Phải có base_version của bản gốc, kể cả null',
    );
  });

  it('10-F5.1: hai dòng sai ở to.1 và cc.0 báo đúng hai dòng đó', () => {
    const errors = validateConfigDraft(
      edit(({ to, cc }) => ({
        to: [to[0]!, { ...to[1]!, value: 'sai' }],
        cc: [{ ...cc[0]!, value: 'cung-sai' }, cc[1]!],
      })),
    );
    expectSafe(
      same(errors, {
        'bank_notify_config.to.1': 'customers:errors.emailInvalid',
        'bank_notify_config.cc.0': 'customers:errors.emailInvalid',
      }),
      'Lỗi phải ở đúng dòng',
    );
  });

  it('10-F5.2: dòng trống ở giữa là lỗi tại dòng đó, dòng sai phía sau giữ đúng số', () => {
    const errors = validateConfigDraft(
      edit(({ to }) => ({ to: [to[0]!, emptyEmailRow(), { ...to[1]!, value: 'sai' }] })),
    );
    expectSafe(
      same(errors, {
        'bank_notify_config.to.1': 'customers:errors.required',
        'bank_notify_config.to.2': 'customers:errors.emailInvalid',
      }),
      'Dòng trống không được làm lệch số dòng',
    );
  });

  it('10-F5.3: sửa rồi sửa lại như cũ là chưa đổi', () => {
    const base = makeConfig();
    const draft = draftFromConfig(base);
    const changed = {
      ...draft,
      to: [{ ...draft.to[0]!, value: 'khac@example.com' }, draft.to[1]!],
    };
    const back = {
      ...changed,
      to: [{ ...changed.to[0]!, value: 'nhan.1@example.com' }, draft.to[1]!],
    };
    expect([
      isConfigDirty(draft, base),
      isConfigDirty(changed, base),
      isConfigDirty(back, base),
    ]).toEqual([false, true, false]);
  });

  it.each(EVENT_KEYS)('10-F5.4: đổi riêng sự kiện %s là đã đổi', (event) => {
    const draft = edit(({ events }) => ({ events: { ...events, [event]: !events[event] } }));
    expect(isConfigDirty(draft, makeConfig())).toBe(true);
  });

  it.each([
    ['địa chỉ nhận', ({ to }: ConfigDraft) => ({ to: [to[0]!, { ...to[1]!, value: 'x' }] })],
    ['địa chỉ đồng gửi', ({ cc }: ConfigDraft) => ({ cc: [{ ...cc[0]!, value: 'x' }, cc[1]!] })],
    ['thêm một dòng trống', ({ cc }: ConfigDraft) => ({ cc: [...cc, emptyEmailRow()] })],
    ['bớt một dòng', ({ to }: ConfigDraft) => ({ to: to.slice(1) })],
    ['thứ tự quy tắc', ({ rules }: ConfigDraft) => ({ rules: [rules[1]!, rules[0]!] })],
    [
      'kiểu quy tắc',
      ({ rules }: ConfigDraft) => ({
        rules: [{ ...rules[0]!, match: 'contains' as const }, rules[1]!],
      }),
    ],
    [
      'mẫu quy tắc',
      ({ rules }: ConfigDraft) => ({ rules: [{ ...rules[0]!, pattern: 'x' }, rules[1]!] }),
    ],
  ])('10-F5.5: đổi %s là đã đổi', (_label, patch) => {
    expect(isConfigDirty(edit(patch), makeConfig())).toBe(true);
  });

  it.each([
    ['mẫu trống', '  ', 'customers:errors.required'],
    ['mẫu quá dài', 'a'.repeat(201), 'customers:errors.tooLong'],
  ] as const)('10-F4.10: quy tắc có %s thì lỗi ở đúng dòng', (_label, pattern, key) => {
    const errors = validateConfigDraft(
      edit(({ rules }) => ({ rules: [rules[0]!, { ...rules[1]!, pattern }] })),
    );
    expectSafe(same(errors, { 'd10_review_rules.1.pattern': key }), 'Lỗi phải ở đúng dòng quy tắc');
  });

  it.each([
    ['to', 'bank_notify_config.to'],
    ['cc', 'bank_notify_config.cc'],
  ] as const)(
    '10-F4.11: danh sách %s có 20 địa chỉ thì đạt, 21 thì lỗi cả danh sách',
    (list, path) => {
      expectSafe(
        same(validateConfigDraft(edit(() => ({ [list]: emails(20) }))), {}),
        '20 địa chỉ là đạt',
      );
      expectSafe(
        same(validateConfigDraft(edit(() => ({ [list]: emails(21) }))), {
          [path]: 'customers:errors.tooManyEmails',
        }),
        'Địa chỉ thứ 21 phải báo ở danh sách',
      );
    },
  );

  it('10-F4.12: 50 quy tắc thì đạt, 51 thì lỗi cả danh sách', () => {
    const rules = (count: number) =>
      Array.from({ length: count }, () => ({ ...emptyRuleRow(), pattern: 'Mẫu' }));
    expectSafe(
      same(validateConfigDraft(edit(() => ({ rules: rules(50) }))), {}),
      '50 quy tắc là đạt',
    );
    expectSafe(
      same(validateConfigDraft(edit(() => ({ rules: rules(51) }))), {
        d10_review_rules: 'customers:errors.tooManyRules',
      }),
      'Quy tắc thứ 51 phải báo ở danh sách',
    );
  });

  it('10-F4.13: quá 20 địa chỉ, một dòng sai và một quy tắc trống cùng lúc hiện đủ ba lỗi', () => {
    const errors = validateConfigDraft(
      edit(() => ({ to: [...emails(20), emptyEmailRow()], rules: [emptyRuleRow()] })),
    );
    expectExactIdSet(
      Object.keys(errors),
      ['bank_notify_config.to', 'bank_notify_config.to.20', 'd10_review_rules.0.pattern'],
      'Các ô có lỗi',
    );
  });

  it('10-F5.6: danh sách đường dẫn lỗi theo đúng các dòng đang có', () => {
    expectExactIdSet(
      configErrorFields(edit(({ to, rules }) => ({ to: to.slice(1), rules: rules.slice(1) }))),
      [
        'bank_notify_config.to',
        'bank_notify_config.to.0',
        'bank_notify_config.cc',
        'bank_notify_config.cc.0',
        'bank_notify_config.cc.1',
        'd10_review_rules',
        'd10_review_rules.0.pattern',
        'd10_review_rules.0.match',
      ],
      'Đường dẫn lỗi',
    );
  });
});
