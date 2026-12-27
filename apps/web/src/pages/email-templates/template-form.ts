import {
  columnKey,
  EMAIL_TEMPLATE_COLUMN_KEYS,
  normalizeText,
  reprocessEmailsSchema,
  updateEmailTemplateSchema,
  type EmailTemplateColumnKey,
  type EmailTemplateDto,
  type ReprocessEmailsInput,
  type UpdateEmailTemplateInput,
} from '@vpm/shared';
import type { TFunction } from 'i18next';

export const MAX_SENDERS = 20;
export const MAX_NAME_LENGTH = 100;
export const MAX_COLUMN_LENGTH = 60;

export interface TemplateDraft {
  name: string;
  senders: string[];
  columns: Record<EmailTemplateColumnKey, string>;
  require_dmarc_pass: boolean;
  repeat_window_hours: number | '';
}

export function templateDraftFrom({ name, definition }: EmailTemplateDto): TemplateDraft {
  const { condition, fields, options } = definition;
  return {
    name,
    senders: [...condition.sender],
    columns: {
      terminal_no: fields.terminal_no.column,
      atm_name: fields.atm_name.column,
      reference_no: fields.reference_no.column,
      contacts: fields.contacts.column,
      step: fields.step.column,
      fault_start_time: fields.fault_start_time.column,
      fault_description: fields.fault_description.column,
      tower: fields.tower.column,
      address: fields.address.column,
    },
    require_dmarc_pass: options.require_dmarc_pass,
    repeat_window_hours: options.repeat_window_hours,
  };
}

/** Chuẩn hóa như schema của máy chủ. Khóa luôn cùng thứ tự, vì `isTemplateDirty` so dạng chuỗi. */
function canonicalDraft(draft: TemplateDraft): TemplateDraft {
  const column = (key: EmailTemplateColumnKey) => draft.columns[key].normalize('NFC').trim();
  return {
    name: normalizeText(draft.name) ?? '',
    senders: draft.senders.map((sender) => sender.trim().toLowerCase()),
    columns: {
      terminal_no: column('terminal_no'),
      atm_name: column('atm_name'),
      reference_no: column('reference_no'),
      contacts: column('contacts'),
      step: column('step'),
      fault_start_time: column('fault_start_time'),
      fault_description: column('fault_description'),
      tower: column('tower'),
      address: column('address'),
    },
    require_dmarc_pass: draft.require_dmarc_pass,
    repeat_window_hours: draft.repeat_window_hours,
  };
}

export function isTemplateDirty(draft: TemplateDraft, base: EmailTemplateDto): boolean {
  return (
    JSON.stringify(canonicalDraft(draft)) !==
    JSON.stringify(canonicalDraft(templateDraftFrom(base)))
  );
}

/** Thân PUT, hoặc `null` khi nháp không qua được đúng schema của máy chủ. */
export function buildTemplateInput(
  draft: TemplateDraft,
  base: EmailTemplateDto,
): UpdateEmailTemplateInput | null {
  const parsed = updateEmailTemplateSchema.safeParse({
    base_version: base.version,
    ...canonicalDraft(draft),
  });
  return parsed.success ? parsed.data : null;
}

export const senderField = (index: number) => `senders.${index}`;
export const columnField = (key: EmailTemplateColumnKey) => `columns.${key}`;

/** Mọi đường dẫn có thể mang lỗi, đúng như máy chủ trả về. */
export function templateErrorFields({ senders }: Pick<TemplateDraft, 'senders'>): string[] {
  return [
    'name',
    'senders',
    ...senders.map((_, index) => senderField(index)),
    'columns',
    ...EMAIL_TEMPLATE_COLUMN_KEYS.map(columnField),
    'require_dmarc_pass',
    'repeat_window_hours',
  ];
}

/** Dòng này và mọi dòng đang trùng với nó: sửa một dòng thì lỗi trùng của cả nhóm hết đúng. */
export function senderPeers({ senders }: TemplateDraft, index: number): string[] {
  const keys = senders.map((sender) => sender.trim().toLowerCase());
  return keys.flatMap((key, at) => (key === keys[index] ? [senderField(at)] : []));
}

/** Như `senderPeers`, cho tên cột. */
export function columnPeers({ columns }: TemplateDraft, key: EmailTemplateColumnKey): string[] {
  const own = columnKey(columns[key]);
  return EMAIL_TEMPLATE_COLUMN_KEYS.filter((item) => columnKey(columns[item]) === own).map(
    columnField,
  );
}

/** Vị trí của mọi giá trị có mặt từ hai lần trở lên. Ô trống không tính là trùng. */
function repeatedIndexes(values: readonly string[]): number[] {
  return values.flatMap((value, index) =>
    value !== '' && values.some((other, at) => at !== index && other === value) ? [index] : [],
  );
}

const ERROR = 'mailbox:templates.errors';

/** Khóa là đường dẫn ô, giá trị là khóa i18n. */
export function validateTemplateDraft(
  draft: TemplateDraft,
  base: EmailTemplateDto,
): Record<string, string> {
  const { name, senders, columns, repeat_window_hours: hours } = canonicalDraft(draft);
  const errors: Record<string, string> = {};

  if (name === '') {
    errors['name'] = `${ERROR}.required`;
  } else if (name.length > MAX_NAME_LENGTH) {
    errors['name'] = `${ERROR}.nameTooLong`;
  }

  if (senders.every((sender) => sender === '')) {
    errors['senders'] = `${ERROR}.senderRequired`;
  } else {
    senders.forEach((sender, index) => {
      if (sender === '') {
        errors[senderField(index)] = `${ERROR}.senderBlank`;
      } else if (!updateEmailTemplateSchema.shape.senders.safeParse([sender]).success) {
        errors[senderField(index)] = `${ERROR}.senderInvalid`;
      }
    });
    for (const index of repeatedIndexes(senders)) {
      errors[senderField(index)] ??= `${ERROR}.senderDuplicate`;
    }
  }

  for (const key of EMAIL_TEMPLATE_COLUMN_KEYS) {
    if (columns[key] === '') {
      errors[columnField(key)] = `${ERROR}.required`;
    } else if (columns[key].length > MAX_COLUMN_LENGTH) {
      errors[columnField(key)] = `${ERROR}.columnTooLong`;
    }
  }
  const columnKeys = EMAIL_TEMPLATE_COLUMN_KEYS.map((key) => columnKey(columns[key]));
  for (const index of repeatedIndexes(columnKeys)) {
    errors[columnField(EMAIL_TEMPLATE_COLUMN_KEYS[index]!)] ??= `${ERROR}.columnDuplicate`;
  }

  if (!updateEmailTemplateSchema.shape.repeat_window_hours.safeParse(hours).success) {
    errors['repeat_window_hours'] = `${ERROR}.hours`;
  }

  // Schema chặn thêm điều chưa có câu riêng ở trên thì vẫn phải báo, không được im lặng.
  if (Object.keys(errors).length === 0 && buildTemplateInput(draft, base) === null) {
    errors['columns'] = `${ERROR}.invalid`;
  }
  return errors;
}

export interface DayRange {
  from: string;
  to: string;
}

export type RangeCheck =
  { ok: true; input: ReprocessEmailsInput } | { ok: false; errors: { from?: string; to?: string } };

/** Kiểm khoảng ngày của hộp chạy lại. Lỗi thứ tự và quá dài thuộc về ô "đến ngày". */
export function checkDayRange(range: DayRange): RangeCheck {
  const parsed = reprocessEmailsSchema.safeParse(range);
  if (parsed.success) {
    return { ok: true, input: parsed.data };
  }
  const dayError = (field: keyof DayRange): string | undefined => {
    if (range[field] === '') {
      return `${ERROR}.dateRequired`;
    }
    return reprocessEmailsSchema.shape[field].safeParse(range[field]).success
      ? undefined
      : `${ERROR}.dateInvalid`;
  };
  const from = dayError('from');
  const to = dayError('to');
  if (from === undefined && to === undefined) {
    // Hai ngày đều đúng mà cả khoảng vẫn sai: ngược thứ tự, hoặc dài quá.
    const rangeError = range.from > range.to ? 'dateOrder' : 'dateTooLong';
    return { ok: false, errors: { to: `${ERROR}.${rangeError}` } };
  }
  return {
    ok: false,
    errors: { ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) },
  };
}

/** Mã lạ (máy chủ mới hơn màn) thì hiện "Không rõ", không hiện mã thô. */
export function modeLabel(t: TFunction, mode: string): string {
  return t(`mailbox:templates.modes.${mode}`, { defaultValue: t('mailbox:unknown') });
}
