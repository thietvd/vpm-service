import {
  createCustomerSchema,
  type CreateCustomerInput,
  type CustomerDto,
  type CustomerLevel,
  type UpdateCustomerInput,
} from '@vpm/shared';

export interface CustomerDraft {
  name: string;
  alias: string;
  register_address: string;
  email: string;
  level: CustomerLevel | null;
  active: boolean;
}

export type CustomerFormField = keyof CustomerDraft;

export const CUSTOMER_FORM_FIELDS: readonly CustomerFormField[] = [
  'name',
  'alias',
  'register_address',
  'email',
  'level',
  'active',
];

export function emptyCustomerDraft(): CustomerDraft {
  return { name: '', alias: '', register_address: '', email: '', level: null, active: true };
}

export function draftFromCustomer(customer: CustomerDto): CustomerDraft {
  return {
    name: customer.name,
    alias: customer.alias ?? '',
    register_address: customer.register_address,
    email: customer.email ?? '',
    level: customer.level,
    active: customer.active,
  };
}

function textOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** PUT thay toàn bộ, nên luôn gửi đủ khóa. Thiếu khóa nào là xóa giá trị cũ của ô đó. */
export function buildCustomerInput(draft: CustomerDraft): CreateCustomerInput {
  return {
    name: draft.name.trim(),
    alias: textOrNull(draft.alias),
    register_address: draft.register_address.trim(),
    email: textOrNull(draft.email),
    level: draft.level,
    active: draft.active,
  };
}

/** `base` là bản gốc của nháp: lấy phiên bản từ cache sẽ ghi đè lần sửa của người khác. */
export function buildCustomerUpdate(draft: CustomerDraft, base: CustomerDto): UpdateCustomerInput {
  return { ...buildCustomerInput(draft), base_version: base.version };
}

function schemaErrorKey(field: CustomerFormField, code: string): string {
  if (code === 'too_small') {
    return 'customers:errors.required';
  }
  if (code === 'too_big') {
    return 'customers:errors.tooLong';
  }
  return field === 'email' ? 'customers:errors.emailInvalid' : 'customers:errors.invalid';
}

/** Giá trị trả về là khóa i18n. */
export function validateCustomerDraft(
  draft: CustomerDraft,
): Partial<Record<CustomerFormField, string>> {
  const errors: Partial<Record<CustomerFormField, string>> = {};
  const parsed = createCustomerSchema.safeParse(buildCustomerInput(draft));
  for (const issue of parsed.error?.issues ?? []) {
    const field = CUSTOMER_FORM_FIELDS.find((item) => item === issue.path[0]);
    if (field !== undefined) {
      errors[field] ??= schemaErrorKey(field, issue.code);
    }
  }
  return errors;
}
