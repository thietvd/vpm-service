import { inspect } from 'node:util';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { EmlStoreError, type StoredFile } from '../../src/storage/eml-store.js';

const FIXED_MESSAGES = {
  put: 'EML_STORE_PUT_FAILED',
  get: 'EML_STORE_GET_FAILED',
  delete: 'EML_STORE_DELETE_FAILED',
  list: 'EML_STORE_LIST_FAILED',
} as const;

/** Đọc hết danh sách của `list`. */
export async function allOf(files: AsyncIterable<StoredFile>): Promise<StoredFile[]> {
  const all: StoredFile[] = [];
  for await (const file of files) {
    all.push(file);
  }
  return all;
}

/** Lỗi phải là EmlStoreError đúng thao tác, thông báo cố định, không mang lỗi gốc hay chi tiết kho. */
export async function expectCleanStoreError(
  action: Promise<unknown>,
  op: keyof typeof FIXED_MESSAGES,
  forbidden: readonly string[],
  { isMissing = false }: { isMissing?: boolean } = {},
): Promise<void> {
  let caught: unknown;
  try {
    await action;
  } catch (err) {
    caught = err;
  }
  expectSafe(caught instanceof EmlStoreError, 'phải ném EmlStoreError');
  const error = caught as EmlStoreError;
  expectSafe(error.op === op, 'sai op');
  expectSafe(error.isMissing === isMissing, 'sai isMissing');
  expectSafe(error.message === FIXED_MESSAGES[op], 'thông báo lỗi phải cố định');
  expectSafe(error.cause === undefined, 'không được có cause');
  const rendered = `${error.message}\n${error.stack ?? ''}\n${inspect(error, { depth: 5 })}`;
  expectSafe(
    forbidden.every((value) => !rendered.includes(value)),
    'lỗi chứa chi tiết kho lưu',
  );
}
