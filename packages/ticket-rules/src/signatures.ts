import type { TicketStatus } from '@vpm/shared';
import type { RuleTicket } from './transitions.js';

export type SignStage = 'SOLVED' | 'APPROVAL';
export type SignerType = 'ENG' | 'CUSTOMER';

export interface RuleSign {
  stage: SignStage;
  signer_type: SignerType;
  submission_no: number;
  invalidated_at: string | null;
}

export type MissingSignature = 'FIELD_ENG' | 'FIELD_CUSTOMER' | 'APPROVAL_CUSTOMER';

export type SignEvent =
  | { kind: 'TRANSITION'; from: TicketStatus; to: TicketStatus }
  | { kind: 'NEW_FIELD_SIGN'; signer_type: SignerType };

function hasValidFieldSign(signs: readonly RuleSign[], signerType: SignerType): boolean {
  return signs.some(
    (s) => s.stage === 'SOLVED' && s.signer_type === signerType && s.invalidated_at === null,
  );
}

export function hasFieldSigns(t: Pick<RuleTicket, 'signs'>): boolean {
  return hasValidFieldSign(t.signs, 'ENG') && hasValidFieldSign(t.signs, 'CUSTOMER');
}

export function hasApprovalSign(t: Pick<RuleTicket, 'signs' | 'submission_no'>): boolean {
  return t.signs.some(
    (s) =>
      s.stage === 'APPROVAL' &&
      s.signer_type === 'CUSTOMER' &&
      s.invalidated_at === null &&
      s.submission_no === t.submission_no,
  );
}

export function missingSignatures(t: RuleTicket, to: TicketStatus): MissingSignature[] {
  const missing: MissingSignature[] = [];

  // Đổi luồng ký (anh Thiết chốt 15/12/2026, đặc tả D7 sẽ sửa theo): với BOTH, KTV gửi duyệt chỉ cần
  // chữ ký KTV. Cán bộ chi nhánh có mặt thì ký tại chỗ (tùy chọn), vắng thì ký trên app ở bước chờ duyệt.
  // BEFORE_SUBMIT giữ nguyên: bắt buộc đủ chữ ký KTV và cán bộ chi nhánh tại chỗ.
  const requiresFieldCustomer = t.signature_stage === 'BEFORE_SUBMIT';

  if (t.status === 'SOLVED' && to === 'APPROVAL') {
    if (t.signature_stage === 'BEFORE_SUBMIT' || t.signature_stage === 'BOTH') {
      if (!hasValidFieldSign(t.signs, 'ENG')) {
        missing.push('FIELD_ENG');
      }
      if (requiresFieldCustomer && !hasValidFieldSign(t.signs, 'CUSTOMER')) {
        missing.push('FIELD_CUSTOMER');
      }
    }
    return missing;
  }

  if (t.status === 'APPROVAL' && to === 'SUCCESS') {
    if (t.signature_stage === 'BEFORE_SUBMIT' || t.signature_stage === 'BOTH') {
      if (!hasValidFieldSign(t.signs, 'ENG')) {
        missing.push('FIELD_ENG');
      }
      if (requiresFieldCustomer && !hasValidFieldSign(t.signs, 'CUSTOMER')) {
        missing.push('FIELD_CUSTOMER');
      }
    }
    if (t.signature_stage === 'AT_APPROVAL' || t.signature_stage === 'BOTH') {
      if (!hasApprovalSign(t)) {
        missing.push('APPROVAL_CUSTOMER');
      }
    }
    return missing;
  }

  return missing;
}

export function invalidateSigns<T extends RuleSign>(
  signs: readonly T[],
  event: SignEvent,
  at: string,
): T[] {
  const shouldInvalidate = (s: T): boolean => {
    if (s.invalidated_at !== null) {
      return false;
    }
    if (event.kind === 'NEW_FIELD_SIGN') {
      return s.stage === 'SOLVED' && s.signer_type === event.signer_type;
    }
    if (event.from === 'APPROVAL' && event.to === 'REJECTED') {
      return s.stage === 'APPROVAL';
    }
    if (event.from === 'REJECTED' && event.to === 'ASSIGN') {
      return s.stage === 'SOLVED' || s.stage === 'APPROVAL';
    }
    return false;
  };

  return signs.map((s) => (shouldInvalidate(s) ? { ...s, invalidated_at: at } : { ...s }));
}
