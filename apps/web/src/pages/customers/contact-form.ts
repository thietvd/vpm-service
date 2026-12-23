import {
  createContactSchema,
  type ContactDto,
  type ContactGender,
  type CreateContactInput,
  type UpdateContactInput,
} from '@vpm/shared';

export interface ContactDraft {
  name: string;
  gender: ContactGender | null;
  title: string;
  duty: string;
  office_phone: string;
  mobile_phone: string;
  home_phone: string;
  email: string;
}

export type ContactFormField = keyof ContactDraft;

export const CONTACT_FORM_FIELDS: readonly ContactFormField[] = [
  'name',
  'gender',
  'title',
  'duty',
  'office_phone',
  'mobile_phone',
  'home_phone',
  'email',
];

export function emptyContactDraft(): ContactDraft {
  return {
    name: '',
    gender: null,
    title: '',
    duty: '',
    office_phone: '',
    mobile_phone: '',
    home_phone: '',
    email: '',
  };
}

export function draftFromContact(contact: ContactDto): ContactDraft {
  return {
    name: contact.name,
    gender: contact.gender,
    title: contact.title ?? '',
    duty: contact.duty ?? '',
    office_phone: contact.office_phone ?? '',
    mobile_phone: contact.mobile_phone,
    home_phone: contact.home_phone ?? '',
    email: contact.email ?? '',
  };
}

function textOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function buildFields<G extends ContactGender | null>(draft: ContactDraft & { gender: G }) {
  return {
    name: draft.name.trim(),
    gender: draft.gender as G,
    title: textOrNull(draft.title),
    duty: textOrNull(draft.duty),
    office_phone: textOrNull(draft.office_phone),
    mobile_phone: draft.mobile_phone.trim(),
    home_phone: textOrNull(draft.home_phone),
    email: textOrNull(draft.email),
  };
}

/** PUT thay toàn bộ, nên luôn gửi đủ khóa. Thiếu khóa nào là xóa giá trị cũ của ô đó. */
export function buildContactInput(
  draft: ContactDraft & { gender: ContactGender },
): CreateContactInput {
  return buildFields(draft);
}

/** `base` là bản gốc của nháp: lấy phiên bản từ cache sẽ ghi đè lần sửa của người khác. */
export function buildContactUpdate(
  draft: ContactDraft & { gender: ContactGender },
  base: ContactDto,
): UpdateContactInput {
  return { ...buildContactInput(draft), base_version: base.version };
}

function schemaErrorKey(draft: ContactDraft, field: ContactFormField, code: string): string {
  if (code === 'too_small' || (field === 'gender' && draft.gender === null)) {
    return 'customers:errors.required';
  }
  if (code === 'too_big') {
    return 'customers:errors.tooLong';
  }
  return field === 'email' ? 'customers:errors.emailInvalid' : 'customers:errors.invalid';
}

/** Giá trị trả về là khóa i18n. */
export function validateContactDraft(
  draft: ContactDraft,
): Partial<Record<ContactFormField, string>> {
  const errors: Partial<Record<ContactFormField, string>> = {};
  const parsed = createContactSchema.safeParse(buildFields(draft));
  for (const issue of parsed.error?.issues ?? []) {
    const field = CONTACT_FORM_FIELDS.find((item) => item === issue.path[0]);
    if (field !== undefined) {
      errors[field] ??= schemaErrorKey(draft, field, issue.code);
    }
  }
  return errors;
}
