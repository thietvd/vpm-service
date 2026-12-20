import {
  CATALOG_CODE_RE,
  CATALOG_GROUPS,
  type CatalogGroup,
  type CatalogItemDto,
  type UpsertCatalogInput,
} from '@vpm/shared';

export const CATALOG_MAX_ITEMS = 500;
export const CATALOG_LABEL_MAX = 200;
export const CATALOG_SORT_MAX = 2_147_483_647;

export interface CatalogDraftRow {
  key: string;
  isNew: boolean;
  code: string;
  parent_code: string | null;
  label_vi: string;
  label_en: string;
  sort: string;
  active: boolean;
}

export type CatalogFieldError =
  | 'required'
  | 'code_format'
  | 'duplicate'
  | 'not_extensible'
  | 'too_long'
  | 'sort_integer'
  | 'sort_range'
  | 'parent_invalid'
  | 'parent_not_loaded'
  | 'stale_row';

export type CatalogRowErrors = Partial<
  Record<'code' | 'parent_code' | 'label_vi' | 'label_en' | 'sort', CatalogFieldError>
>;

export type CatalogUpsertResult =
  | { ok: true; input: UpsertCatalogInput }
  | { ok: false; rowErrors: Record<string, CatalogRowErrors>; formError: 'too_many' | null };

export interface CatalogParentOption {
  value: string;
  label_vi: string;
  label_en: string;
  inactive: boolean;
  disabled: boolean;
}

const SORT_DIGITS_RE = /^\d+$/;

function normalizeCodeKey(code: string): string {
  return code.trim().normalize('NFC').toLowerCase();
}

function normalizeParentKey(code: string): string {
  return code.normalize('NFC').toLowerCase();
}

function parseSort(
  raw: string,
): { ok: true; value: number } | { ok: false; error: 'sort_integer' | 'sort_range' } {
  const trimmed = raw.trim();
  if (!SORT_DIGITS_RE.test(trimmed)) {
    return { ok: false, error: 'sort_integer' };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value > CATALOG_SORT_MAX) {
    return { ok: false, error: 'sort_range' };
  }
  return { ok: true, value };
}

export function canAddCatalogCode(group: CatalogGroup): boolean {
  return CATALOG_GROUPS[group].extensible;
}

export function hasParentGroup(group: CatalogGroup): boolean {
  const meta = CATALOG_GROUPS[group];
  return 'parentGroup' in meta && Boolean(meta.parentGroup);
}

export function createCatalogDraft(items: readonly CatalogItemDto[]): CatalogDraftRow[] {
  return items.map((item) => ({
    key: 'id:' + item.id,
    isNew: false,
    code: item.code,
    parent_code: item.parent_code,
    label_vi: item.label_vi,
    label_en: item.label_en,
    sort: String(item.sort),
    active: item.active,
  }));
}

export function catalogParentOptions(
  lines: readonly CatalogItemDto[],
  currentParent: string | null,
): CatalogParentOption[] {
  const options: CatalogParentOption[] = [];
  const activeKeys = new Set<string>();

  for (const line of lines) {
    if (line.active) {
      activeKeys.add(normalizeParentKey(line.code));
      options.push({
        value: line.code,
        label_vi: line.label_vi,
        label_en: line.label_en,
        inactive: false,
        disabled: false,
      });
    }
  }

  if (currentParent !== null) {
    const currentKey = normalizeParentKey(currentParent);
    if (!activeKeys.has(currentKey)) {
      const inactiveMatch = lines.find(
        (line) => !line.active && normalizeParentKey(line.code) === currentKey,
      );
      options.unshift({
        value: currentParent,
        label_vi: inactiveMatch ? inactiveMatch.label_vi : currentParent,
        label_en: inactiveMatch ? inactiveMatch.label_en : currentParent,
        inactive: true,
        disabled: true,
      });
    }
  }

  return options;
}

export function buildCatalogUpsert(
  group: CatalogGroup,
  loaded: readonly CatalogItemDto[],
  draft: readonly CatalogDraftRow[],
  activeParents: readonly CatalogItemDto[] | null,
): CatalogUpsertResult {
  const hasParent = hasParentGroup(group);
  const extensible = canAddCatalogCode(group);

  const loadedByKey = new Map<string, CatalogItemDto>();
  const seenCodes = new Set<string>();
  for (const item of loaded) {
    loadedByKey.set('id:' + item.id, item);
    seenCodes.add(normalizeCodeKey(item.code));
  }

  const activeParentKeys =
    activeParents === null
      ? null
      : new Set(
          activeParents
            .filter((parent) => parent.active)
            .map((parent) => normalizeParentKey(parent.code)),
        );

  const items: UpsertCatalogInput['items'] = [];
  const allRowErrors: Record<string, CatalogRowErrors> = {};

  for (const row of draft) {
    const labelVi = row.label_vi.trim();
    const labelEn = row.label_en.trim();
    const sortResult = parseSort(row.sort);
    const effectiveParent = hasParent ? row.parent_code : null;
    const loadedItem = row.isNew ? undefined : loadedByKey.get(row.key);

    if (!row.isNew) {
      if (!loadedItem) {
        allRowErrors[row.key] = { code: 'stale_row' };
        continue;
      }
      const labelChanged =
        labelVi !== loadedItem.label_vi.trim() || labelEn !== loadedItem.label_en.trim();
      const sortChanged = !sortResult.ok || sortResult.value !== loadedItem.sort;
      const activeChanged = row.active !== loadedItem.active;
      const parentChanged = hasParent && effectiveParent !== loadedItem.parent_code;
      if (!labelChanged && !sortChanged && !activeChanged && !parentChanged) {
        continue;
      }
    }

    const rowErrors: CatalogRowErrors = {};
    let code: string;

    if (row.isNew) {
      code = row.code.trim();
      if (code.length === 0) {
        rowErrors.code = 'required';
      } else if (!CATALOG_CODE_RE.test(code)) {
        rowErrors.code = 'code_format';
      } else if (!extensible) {
        rowErrors.code = 'not_extensible';
      } else {
        const codeKey = normalizeCodeKey(code);
        if (seenCodes.has(codeKey)) {
          rowErrors.code = 'duplicate';
        } else {
          seenCodes.add(codeKey);
        }
      }
    } else {
      code = loadedItem!.code;
    }

    if (labelVi.length === 0) {
      rowErrors.label_vi = 'required';
    } else if (labelVi.length > CATALOG_LABEL_MAX) {
      rowErrors.label_vi = 'too_long';
    }

    if (labelEn.length === 0) {
      rowErrors.label_en = 'required';
    } else if (labelEn.length > CATALOG_LABEL_MAX) {
      rowErrors.label_en = 'too_long';
    }

    if (!sortResult.ok) {
      rowErrors.sort = sortResult.error;
    }

    if (hasParent && effectiveParent !== null) {
      if (activeParentKeys === null) {
        rowErrors.parent_code = 'parent_not_loaded';
      } else if (!activeParentKeys.has(normalizeParentKey(effectiveParent))) {
        rowErrors.parent_code = 'parent_invalid';
      }
    }

    if (Object.keys(rowErrors).length > 0) {
      allRowErrors[row.key] = rowErrors;
      continue;
    }

    if (sortResult.ok) {
      items.push({
        code,
        parent_code: effectiveParent,
        label_vi: labelVi,
        label_en: labelEn,
        sort: sortResult.value,
        active: row.active,
      });
    }
  }

  if (Object.keys(allRowErrors).length > 0) {
    return { ok: false, rowErrors: allRowErrors, formError: null };
  }

  if (items.length > CATALOG_MAX_ITEMS) {
    return { ok: false, rowErrors: {}, formError: 'too_many' };
  }

  return { ok: true, input: { items } };
}
