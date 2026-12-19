import type { Page } from '@vpm/shared';

type Id = number | string;
type FetchPage<T> = (page: number) => Promise<Page<T>>;
interface PageOptions<T> {
  maxPages?: number;
  pageSize?: number;
  getId?: (item: T) => Id;
}
interface ComparisonOptions {
  ordered?: boolean;
}

/** Chỉ truyền câu cố định vào fixedMessage cũng như label của các helper dưới đây. */
export function expectSafe(condition: boolean, fixedMessage: string): void {
  if (condition !== true) throw new Error(fixedMessage);
}

function isId(value: unknown): value is Id {
  return typeof value === 'string' ? value.trim().length > 0 : Number.isSafeInteger(value);
}

export function expectExactIdSet(
  actual: readonly Id[],
  expected: readonly Id[],
  label: string,
  { ordered = false }: ComparisonOptions = {},
): void {
  expectSafe(actual.every(isId) && expected.every(isId), `${label} — ID không hợp lệ`);
  const received = new Set(actual);
  const wanted = new Set(expected);
  const missing = [...wanted].filter((id) => !received.has(id)).length;
  const extra = [...received].filter((id) => !wanted.has(id)).length;
  const repeated = actual.length - received.size;
  const repeatedExpected = expected.length - wanted.size;
  expectSafe(
    missing + extra + repeated + repeatedExpected === 0,
    `${label} — thiếu ${missing}, thừa ${extra}, trùng thực tế ${repeated}, trùng kỳ vọng ${repeatedExpected}`,
  );
  if (ordered) {
    expectSafe(
      actual.every((id, i) => id === expected[i]),
      `${label} — sai thứ tự ID`,
    );
  }
}

function defaultId(item: unknown): Id {
  const id = item && typeof item === 'object' && 'id' in item ? item.id : item;
  if (!isId(id)) throw new Error('ID không hợp lệ');
  return id;
}

/** Trang đầu là 1. Mặc định dùng ID trực tiếp hoặc item.id, suy cỡ trang từ trang đầu. */
export async function collectAllApiPages<T>(
  fetchPage: FetchPage<T>,
  { maxPages = 1000, pageSize, getId = defaultId, label }: PageOptions<T> & { label?: string } = {},
): Promise<T[]> {
  const prefix = label ? `${label} — ` : '';
  expectSafe(Number.isSafeInteger(maxPages) && maxPages > 0, prefix + 'Sai giới hạn trang');
  if (pageSize !== undefined) {
    expectSafe(Number.isSafeInteger(pageSize) && pageSize > 0, prefix + 'Sai kích thước trang');
  }
  const rows: T[] = [];
  const seen = new Set<Id>();
  let total: number | undefined;
  for (let page = 1; page <= maxPages; page++) {
    let data: Page<T>;
    let ids: unknown[];
    try {
      data = await fetchPage(page);
      ids = data.items.map(getId);
    } catch {
      throw new Error(`${prefix}Không đọc được dữ liệu hoặc ID trang ${page}`);
    }
    total ??= data.total;
    expectSafe(
      Number.isSafeInteger(total) && total >= 0 && total === data.total,
      prefix + 'Sai total giữa các trang',
    );
    pageSize ??= ids.length;
    expectSafe(
      (total === 0 || ids.length > 0) && ids.length === Math.min(pageSize, total - rows.length),
      `${prefix}Sai số dòng trang ${page}`,
    );
    for (const id of ids) {
      if (!isId(id)) throw new Error(`${prefix}ID không hợp lệ ở trang ${page}`);
      expectSafe(!seen.has(id), `${prefix}ID trùng ở trang ${page}`);
      seen.add(id);
    }
    for (const item of data.items) rows.push(item);
    if (rows.length === total) return rows;
  }
  throw new Error(prefix + 'Vượt giới hạn trang');
}

/** readUiPage tự chuyển trang, chờ tải xong rồi đọc total và ID từ UI, độc lập với API. */
export async function expectUiIdsMatchApi<T>(
  fetchPage: FetchPage<T>,
  readUiPage: FetchPage<Id>,
  label: string,
  {
    ordered,
    maxPages,
    getId,
    pageSize,
    uiPageSize,
  }: PageOptions<T> & ComparisonOptions & { uiPageSize?: number } = {},
): Promise<void> {
  const apiIds = await collectAllApiPages(
    async (page) => {
      const { total, items } = await fetchPage(page);
      return { total, items: items.map((item) => (getId ? getId(item) : defaultId(item))) };
    },
    { maxPages, pageSize, label: `${label} (API)` },
  );
  const uiIds = await collectAllApiPages(readUiPage, {
    maxPages,
    pageSize: uiPageSize,
    label: `${label} (UI)`,
  });
  expectExactIdSet(uiIds, apiIds, label, { ordered });
}
