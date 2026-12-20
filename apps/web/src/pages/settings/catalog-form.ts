import type { CatalogGroup, CatalogItemDto, UpsertCatalogInput } from '@vpm/shared';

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
  | 'parent_not_loaded';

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

export function canAddCatalogCode(group: CatalogGroup): boolean;
export function canAddCatalogCode(): boolean {
  throw new Error('chưa làm');
}

export function hasParentGroup(group: CatalogGroup): boolean;
export function hasParentGroup(): boolean {
  throw new Error('chưa làm');
}

export function createCatalogDraft(items: readonly CatalogItemDto[]): CatalogDraftRow[];
export function createCatalogDraft(): CatalogDraftRow[] {
  throw new Error('chưa làm');
}

export function catalogParentOptions(
  lines: readonly CatalogItemDto[],
  currentParent: string | null,
): CatalogParentOption[];
export function catalogParentOptions(): CatalogParentOption[] {
  throw new Error('chưa làm');
}

export function buildCatalogUpsert(
  group: CatalogGroup,
  loaded: readonly CatalogItemDto[],
  draft: readonly CatalogDraftRow[],
  activeParents: readonly CatalogItemDto[] | null,
): CatalogUpsertResult;
export function buildCatalogUpsert(): CatalogUpsertResult {
  throw new Error('chưa làm');
}
