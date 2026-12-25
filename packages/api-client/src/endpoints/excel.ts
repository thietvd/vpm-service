import type { ExcelImportMode, ImportResult } from '@vpm/shared';
import type { Http } from '../http.js';
import type { EquipmentExportQuery } from './equipment.js';

export const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const IMPORT_KINDS = ['equipment', 'modules', 'contacts'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export interface ImportFileInput {
  file: Blob;
  /** Tên thật của tệp. Máy chủ kiểm đuôi `.xlsx`. */
  fileName: string;
  mode: ExcelImportMode;
  dryRun: boolean;
}

export interface ImportEquipmentInput extends ImportFileInput {
  createMissingBranches: boolean;
}

/** Gửi đúng các khóa nhận được. Người gọi tự bỏ phân trang bằng `toEquipmentExportQuery`. */
export function exportEquipment(
  http: Http,
  query: EquipmentExportQuery,
  signal?: AbortSignal,
): Promise<Blob> {
  return http.request<Blob>('GET', '/equipment/export', {
    query: { ...query },
    responseType: 'blob',
    ...(signal ? { signal } : {}),
  });
}

export function downloadImportTemplate(
  http: Http,
  kind: ImportKind,
  signal?: AbortSignal,
): Promise<Blob> {
  return http.request<Blob>('GET', '/equipment/import/template', {
    query: { kind },
    responseType: 'blob',
    ...(signal ? { signal } : {}),
  });
}

/** Máy chủ từ chối khóa lạ, nên không chép thẳng mọi trường của đối tượng truyền vào. */
function buildImportForm(input: ImportFileInput, createMissingBranches?: boolean): FormData {
  const form = new FormData();
  form.append('mode', input.mode);
  form.append('dry_run', String(input.dryRun));
  if (createMissingBranches !== undefined) {
    form.append('create_missing_branches', String(createMissingBranches));
  }
  form.append('file', input.file, input.fileName);
  return form;
}

function postImport(
  http: Http,
  path: string,
  form: FormData,
  signal: AbortSignal | undefined,
): Promise<ImportResult> {
  return http.request<ImportResult>('POST', path, {
    body: form,
    ...(signal ? { signal } : {}),
  });
}

export function importEquipment(
  http: Http,
  input: ImportEquipmentInput,
  signal?: AbortSignal,
): Promise<ImportResult> {
  const form = buildImportForm(input, input.createMissingBranches);
  return postImport(http, '/equipment/import', form, signal);
}

/** Không gửi `create_missing_branches`: máy chủ trả 400 khi biểu mẫu module có khóa này. */
export function importModules(
  http: Http,
  input: ImportFileInput,
  signal?: AbortSignal,
): Promise<ImportResult> {
  return postImport(http, '/equipment/import-modules', buildImportForm(input), signal);
}

/** Không gửi `create_missing_branches`, như `importModules`. */
export function importContacts(
  http: Http,
  input: ImportFileInput,
  signal?: AbortSignal,
): Promise<ImportResult> {
  return postImport(http, '/equipment/import-contacts', buildImportForm(input), signal);
}
