import { describe, expect, it } from 'vitest';
import type { SignatureStage, TicketStatus } from '@vpm/shared';
import { expectSafeEqual } from '../../../apps/web/test/helpers/safe-expect.js';
import {
  hasApprovalSign,
  hasFieldSigns,
  invalidateSigns,
  missingSignatures,
  type RuleSign,
  type RuleTicket,
} from '../src/index.js';

function makeTicket(overrides: Partial<RuleTicket> = {}): RuleTicket {
  return {
    status: 'SOLVED',
    signature_stage: 'BOTH',
    engineer_id: 3,
    station_id: 1,
    customer_id: 1,
    branch_id: 10,
    submission_no: 1,
    signs: [],
    tms_closed_at: null,
    missing_fields: [],
    ...overrides,
  };
}

describe('hasFieldSigns', () => {
  it('returns true when both ENG and CUSTOMER SOLVED signs are valid', () => {
    const t = makeTicket({
      signs: [
        { stage: 'SOLVED', signer_type: 'ENG', submission_no: 1, invalidated_at: null },
        { stage: 'SOLVED', signer_type: 'CUSTOMER', submission_no: 1, invalidated_at: null },
      ],
    });
    expect(hasFieldSigns(t)).toBe(true);
  });

  it('ignores invalidated field signs', () => {
    const t = makeTicket({
      signs: [
        { stage: 'SOLVED', signer_type: 'ENG', submission_no: 1, invalidated_at: null },
        {
          stage: 'SOLVED',
          signer_type: 'CUSTOMER',
          submission_no: 1,
          invalidated_at: '2026-12-14T10:00:00+07:00',
        },
      ],
    });
    expect(hasFieldSigns(t)).toBe(false);
  });

  it('keeps counting valid field signs from earlier submission_no', () => {
    const t = makeTicket({
      submission_no: 2,
      signs: [
        { stage: 'SOLVED', signer_type: 'ENG', submission_no: 0, invalidated_at: null },
        { stage: 'SOLVED', signer_type: 'CUSTOMER', submission_no: 1, invalidated_at: null },
      ],
    });
    expect(hasFieldSigns(t)).toBe(true);
  });
});

describe('hasApprovalSign', () => {
  it('returns true when valid APPROVAL CUSTOMER sign matches current submission_no', () => {
    const t = makeTicket({
      status: 'APPROVAL',
      submission_no: 2,
      signs: [
        { stage: 'APPROVAL', signer_type: 'CUSTOMER', submission_no: 2, invalidated_at: null },
      ],
    });
    expect(hasApprovalSign(t)).toBe(true);
  });

  it('ignores APPROVAL sign from older submission_no', () => {
    const t = makeTicket({
      status: 'APPROVAL',
      submission_no: 2,
      signs: [
        { stage: 'APPROVAL', signer_type: 'CUSTOMER', submission_no: 1, invalidated_at: null },
      ],
    });
    expect(hasApprovalSign(t)).toBe(false);
  });

  it('ignores invalidated APPROVAL sign', () => {
    const t = makeTicket({
      status: 'APPROVAL',
      submission_no: 2,
      signs: [
        {
          stage: 'APPROVAL',
          signer_type: 'CUSTOMER',
          submission_no: 2,
          invalidated_at: '2026-12-14T11:00:00+07:00',
        },
      ],
    });
    expect(hasApprovalSign(t)).toBe(false);
  });
});

describe('missingSignatures', () => {
  it.each<{
    label: string;
    status: TicketStatus;
    to: TicketStatus;
    stage: SignatureStage;
    signs: RuleSign[];
    expected: string[];
  }>([
    {
      label: 'SOLVED -> APPROVAL BEFORE_SUBMIT missing both',
      status: 'SOLVED',
      to: 'APPROVAL',
      stage: 'BEFORE_SUBMIT',
      signs: [],
      expected: ['FIELD_ENG', 'FIELD_CUSTOMER'],
    },
    {
      // Đổi luồng ký 15/12/2026: BOTH gửi duyệt chỉ cần chữ ký KTV; cán bộ chi nhánh ký tại chỗ là tùy chọn.
      label: 'SOLVED -> APPROVAL BOTH only needs ENG (branch officer optional)',
      status: 'SOLVED',
      to: 'APPROVAL',
      stage: 'BOTH',
      signs: [{ stage: 'SOLVED', signer_type: 'ENG', submission_no: 0, invalidated_at: null }],
      expected: [],
    },
    {
      label: 'SOLVED -> APPROVAL BOTH missing ENG',
      status: 'SOLVED',
      to: 'APPROVAL',
      stage: 'BOTH',
      signs: [{ stage: 'SOLVED', signer_type: 'CUSTOMER', submission_no: 0, invalidated_at: null }],
      expected: ['FIELD_ENG'],
    },
    {
      label: 'SOLVED -> APPROVAL AT_APPROVAL needs no signs',
      status: 'SOLVED',
      to: 'APPROVAL',
      stage: 'AT_APPROVAL',
      signs: [],
      expected: [],
    },
    {
      label: 'APPROVAL -> SUCCESS BEFORE_SUBMIT missing ENG',
      status: 'APPROVAL',
      to: 'SUCCESS',
      stage: 'BEFORE_SUBMIT',
      signs: [{ stage: 'SOLVED', signer_type: 'CUSTOMER', submission_no: 0, invalidated_at: null }],
      expected: ['FIELD_ENG'],
    },
    {
      label: 'APPROVAL -> SUCCESS AT_APPROVAL missing approval sign',
      status: 'APPROVAL',
      to: 'SUCCESS',
      stage: 'AT_APPROVAL',
      signs: [],
      expected: ['APPROVAL_CUSTOMER'],
    },
    {
      label: 'APPROVAL -> SUCCESS BOTH needs ENG and bank approval sign, not branch field sign',
      status: 'APPROVAL',
      to: 'SUCCESS',
      stage: 'BOTH',
      signs: [],
      expected: ['FIELD_ENG', 'APPROVAL_CUSTOMER'],
    },
    {
      label: 'other transitions return empty array',
      status: 'SOLVING',
      to: 'SOLVED',
      stage: 'BOTH',
      signs: [],
      expected: [],
    },
  ])('$label', ({ status, to, stage, signs, expected }) => {
    const t = makeTicket({ status, signature_stage: stage, signs });
    expect(missingSignatures(t, to)).toEqual(expected);
  });
});

describe('invalidateSigns', () => {
  interface ExtendedSign extends RuleSign {
    id: number;
    signer_name: string;
  }

  const baseSigns = (): ExtendedSign[] => [
    {
      id: 1,
      signer_name: 'KTV 1',
      stage: 'SOLVED',
      signer_type: 'ENG',
      submission_no: 1,
      invalidated_at: null,
    },
    {
      id: 2,
      signer_name: 'Cán bộ chi nhánh',
      stage: 'SOLVED',
      signer_type: 'CUSTOMER',
      submission_no: 1,
      invalidated_at: null,
    },
    {
      id: 3,
      signer_name: 'Người ký ngân hàng',
      stage: 'APPROVAL',
      signer_type: 'CUSTOMER',
      submission_no: 1,
      invalidated_at: null,
    },
    {
      id: 4,
      signer_name: 'KTV cũ',
      stage: 'SOLVED',
      signer_type: 'ENG',
      submission_no: 0,
      invalidated_at: '2026-12-13T09:00:00+07:00',
    },
  ];

  const at = '2026-12-14T15:00:00+07:00';

  it('APPROVAL -> REJECTED invalidates only APPROVAL signs and preserves SOLVED and extra fields', () => {
    const input = baseSigns();
    const snapshot = structuredClone(input);

    const out = invalidateSigns(
      input,
      { kind: 'TRANSITION', from: 'APPROVAL', to: 'REJECTED' },
      at,
    );

    expectSafeEqual(
      input,
      snapshot,
      'Mảng chữ ký đầu vào không được bị sửa sau APPROVAL -> REJECTED',
    );
    expect(out).not.toBe(input);
    expect(out.map((s) => [s.id, s.invalidated_at])).toEqual([
      [1, null],
      [2, null],
      [3, at],
      [4, '2026-12-13T09:00:00+07:00'],
    ]);
    expect(out[2]?.signer_name).toBe('Người ký ngân hàng');
  });

  it('REJECTED -> ASSIGN invalidates both SOLVED and APPROVAL signs without overwriting existing invalidated_at', () => {
    const input = baseSigns();
    const snapshot = structuredClone(input);

    const out = invalidateSigns(input, { kind: 'TRANSITION', from: 'REJECTED', to: 'ASSIGN' }, at);

    expectSafeEqual(
      input,
      snapshot,
      'Mảng chữ ký đầu vào không được bị sửa sau REJECTED -> ASSIGN',
    );
    expect(out.map((s) => [s.id, s.invalidated_at])).toEqual([
      [1, at],
      [2, at],
      [3, at],
      [4, '2026-12-13T09:00:00+07:00'],
    ]);
  });

  it('NEW_FIELD_SIGN invalidates only SOLVED signs of the matching signer_type', () => {
    const input = baseSigns();
    const snapshot = structuredClone(input);

    const out = invalidateSigns(input, { kind: 'NEW_FIELD_SIGN', signer_type: 'CUSTOMER' }, at);

    expectSafeEqual(input, snapshot, 'Mảng chữ ký đầu vào không được bị sửa sau NEW_FIELD_SIGN');
    expect(out.map((s) => [s.id, s.invalidated_at])).toEqual([
      [1, null],
      [2, at],
      [3, null],
      [4, '2026-12-13T09:00:00+07:00'],
    ]);
  });

  it('other transitions leave signs unchanged and return a new array', () => {
    const input = baseSigns();
    const out = invalidateSigns(input, { kind: 'TRANSITION', from: 'SOLVED', to: 'APPROVAL' }, at);

    expect(out).not.toBe(input);
    expectSafeEqual(out, input, 'Chuyển trạng thái khác phải giữ nguyên toàn bộ chữ ký');
  });
});
