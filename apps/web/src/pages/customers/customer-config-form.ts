import {
  bankNotifyConfigSchema,
  d10ReviewRuleSchema,
  updateCustomerConfigSchema,
  type BankNotifyEvents,
  type CustomerConfigDto,
  type D10ReviewRule,
  type UpdateCustomerConfigInput,
} from '@vpm/shared';

/** `rowId` chỉ làm key React, để xóa một dòng không làm mất tiêu điểm của dòng khác. Không gửi đi. */
export interface EmailRow {
  rowId: string;
  value: string;
}

export interface RuleRow {
  rowId: string;
  match: D10ReviewRule['match'];
  pattern: string;
}

export interface ConfigDraft {
  to: EmailRow[];
  cc: EmailRow[];
  events: BankNotifyEvents;
  rules: RuleRow[];
}

/** Đường dẫn lỗi của từng danh sách, đúng như máy chủ trả về. */
export const CONFIG_LIST_PATHS = {
  to: 'bank_notify_config.to',
  cc: 'bank_notify_config.cc',
  rules: 'd10_review_rules',
} as const;

let lastRowId = 0;

function nextRowId(): string {
  lastRowId += 1;
  return `row-${lastRowId}`;
}

export function emptyEmailRow(): EmailRow {
  return { rowId: nextRowId(), value: '' };
}

export function emptyRuleRow(): RuleRow {
  return { rowId: nextRowId(), match: 'prefix', pattern: '' };
}

export function draftFromConfig(config: CustomerConfigDto): ConfigDraft {
  const { to, cc, events } = config.bank_notify_config;
  const emailRow = (value: string): EmailRow => ({ rowId: nextRowId(), value });
  return {
    to: to.map(emailRow),
    cc: cc.map(emailRow),
    events: { ...events },
    rules: config.d10_review_rules.map(({ match, pattern }) => ({
      rowId: nextRowId(),
      match,
      pattern,
    })),
  };
}

type ConfigValues = Omit<UpdateCustomerConfigInput, 'base_version'>;

/** Chép từng khóa theo thứ tự cố định, vì `isConfigDirty` so hai bản dạng chuỗi. */
function canonicalValues(config: ConfigValues): ConfigValues {
  const { to, cc, events } = config.bank_notify_config;
  return {
    bank_notify_config: {
      to: to.map((value) => value.trim()),
      cc: cc.map((value) => value.trim()),
      events: {
        NEW: events.NEW,
        ASSIGN: events.ASSIGN,
        PAUSE: events.PAUSE,
        ARRIVED: events.ARRIVED,
        SOLVING: events.SOLVING,
        SOLVED: events.SOLVED,
        APPROVAL: events.APPROVAL,
      },
    },
    d10_review_rules: config.d10_review_rules.map(({ match, pattern }) => ({
      match,
      pattern: pattern.trim(),
    })),
  };
}

function draftValues({ to, cc, events, rules }: ConfigDraft): ConfigValues {
  return canonicalValues({
    bank_notify_config: {
      to: to.map((row) => row.value),
      cc: cc.map((row) => row.value),
      events,
    },
    d10_review_rules: rules,
  });
}

/**
 * PUT thay toàn bộ. Không tự bỏ dòng trống, để số dòng trong lỗi máy chủ trùng dòng đang hiện.
 * `base` là bản gốc của nháp, chưa lưu lần nào thì phiên bản là `null`.
 */
export function buildConfigInput(
  draft: ConfigDraft,
  base: CustomerConfigDto,
): UpdateCustomerConfigInput {
  return { ...draftValues(draft), base_version: base.version };
}

export function isConfigDirty(draft: ConfigDraft, base: CustomerConfigDto): boolean {
  return JSON.stringify(draftValues(draft)) !== JSON.stringify(canonicalValues(base));
}

/** Mọi đường dẫn có thể mang lỗi, theo đúng các dòng đang có. */
export function configErrorFields({ to, cc, rules }: ConfigDraft): string[] {
  const { to: toPath, cc: ccPath, rules: rulesPath } = CONFIG_LIST_PATHS;
  return [
    toPath,
    ...to.map((_, index) => `${toPath}.${index}`),
    ccPath,
    ...cc.map((_, index) => `${ccPath}.${index}`),
    rulesPath,
    ...rules.flatMap((_, index) => [
      `${rulesPath}.${index}.pattern`,
      `${rulesPath}.${index}.match`,
    ]),
  ];
}

/** Lỗi của cả danh sách (quá số dòng), không phải của một dòng. */
function hasListIssue(parsed: { error?: { issues: { path: PropertyKey[] }[] } }): boolean {
  return parsed.error?.issues.some((issue) => issue.path.length === 0) ?? false;
}

function rowErrorKey(isBlank: boolean, code: string, formatKey: string): string {
  if (isBlank) {
    return 'customers:errors.required';
  }
  return code === 'too_big' ? 'customers:errors.tooLong' : formatKey;
}

/**
 * Khóa là đường dẫn ô, giá trị là khóa i18n. Kiểm riêng từng dòng, vì schema thấy danh sách quá dài
 * thì không báo lỗi của dòng nữa.
 */
export function validateConfigDraft(draft: ConfigDraft): Record<string, string> {
  const { bank_notify_config: notify, d10_review_rules: rules } = draftValues(draft);
  const errors: Record<string, string> = {};
  for (const list of ['to', 'cc'] as const) {
    const path = CONFIG_LIST_PATHS[list];
    const schema = bankNotifyConfigSchema.shape[list];
    notify[list].forEach((value, index) => {
      const issue = schema.safeParse([value]).error?.issues[0];
      if (issue !== undefined) {
        errors[`${path}.${index}`] = rowErrorKey(
          value === '',
          issue.code,
          'customers:errors.emailInvalid',
        );
      }
    });
    if (hasListIssue(schema.safeParse(notify[list]))) {
      errors[path] = 'customers:errors.tooManyEmails';
    }
  }
  rules.forEach((rule, index) => {
    for (const issue of d10ReviewRuleSchema.safeParse(rule).error?.issues ?? []) {
      errors[`${CONFIG_LIST_PATHS.rules}.${index}.${issue.path.join('.')}`] ??= rowErrorKey(
        rule.pattern === '',
        issue.code,
        'customers:errors.invalid',
      );
    }
  });
  if (hasListIssue(updateCustomerConfigSchema.shape.d10_review_rules.safeParse(rules))) {
    errors[CONFIG_LIST_PATHS.rules] = 'customers:errors.tooManyRules';
  }
  return errors;
}
