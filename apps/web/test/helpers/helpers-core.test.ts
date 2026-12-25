import { expect, it } from 'vitest';
import {
  collectAllApiPages,
  expectExactIdSet,
  expectSafe,
  expectUiIdsMatchApi,
} from '../../e2e/helpers-core';

const sentinel = 'SENTINEL-9f3a';

async function failure(run: () => unknown, expected: RegExp) {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    expect(!message.includes(sentinel)).toBe(true);
    expect(message).toMatch(expected);
    return;
  }
  throw new Error('Ca đối chứng phải thất bại');
}

it('chỉ báo câu cố định', async () => {
  expectSafe(true, 'ok');
  await failure(() => expectSafe(sentinel.length === 0, 'Sai dữ liệu'), /^Sai dữ liệu$/);
});

it('đếm ID phân biệt thiếu, thừa và số lần lặp của cả hai phía', async () => {
  expectExactIdSet([1, '2'], ['2', 1], 'ID');
  await failure(
    () => expectExactIdSet([sentinel, 1, 1, 1], ['1', 2, 2, 3], 'ID'),
    /thiếu 3, thừa 2, trùng thực tế 2, trùng kỳ vọng 1/,
  );
  await failure(() => expectExactIdSet([1, 1], [1, 1], 'ID'), /trùng/);
  await failure(
    () => expectExactIdSet([sentinel, 1], [1, sentinel], 'ID', { ordered: true }),
    /thứ tự/,
  );
});

const pages =
  <T>(...items: T[][]) =>
  (page: number) =>
    Promise.resolve({ total: items.flat().length, items: items[page - 1]! });

it('gom từ trang 1 đến đủ tổng, kể cả trang rỗng và trang cuối ngắn', async () => {
  expect(await collectAllApiPages(pages([]))).toEqual([]);
  expect(await collectAllApiPages(pages([1, 2], [3]))).toEqual([1, 2, 3]);
  expect(await collectAllApiPages(pages([{ id: 1 }], [{ id: 2 }]))).toHaveLength(2);
});

it('chặn lặp, kể cả trùng một phần, khóa tùy chọn và dữ liệu thiếu ID', async () => {
  await failure(() => collectAllApiPages(pages([1, 2], [3, 2])), /trùng/);
  await failure(() => collectAllApiPages(pages([{ id: sentinel }], [{ id: sentinel }])), /trùng/);
  await failure(
    () =>
      collectAllApiPages(pages([{ key: sentinel }, { key: sentinel }]), {
        getId: (row) => row.key,
      }),
    /trùng/,
  );
  await failure(() => collectAllApiPages(pages([{ key: sentinel }])), /ID/);
});

it('chặn tổng sai, tổng thay đổi, trang thiếu/thừa, giới hạn và lỗi đọc', async () => {
  const fetch = (total: number, items: string[]) => () => Promise.resolve({ total, items });
  for (const n of [-1, 0.5, NaN]) {
    await failure(() => collectAllApiPages(fetch(n, [])), /total/);
  }
  await failure(() => collectAllApiPages((i) => fetch(i + 1, [sentinel])()), /total/);
  await failure(() => collectAllApiPages(fetch(0, [sentinel])), /số dòng/);
  await failure(() => collectAllApiPages(fetch(2, [])), /số dòng/);
  await failure(() => collectAllApiPages(pages([1], [2]), { pageSize: 2 }), /số dòng/);
  await failure(() => collectAllApiPages(pages([1], [2]), { maxPages: 1 }), /giới hạn/);
  await failure(() => collectAllApiPages(() => Promise.reject(new Error(sentinel))), /trang/);
});

it('đọc độc lập mọi trang UI và API, phát hiện sai tập, sai thứ tự và trùng', async () => {
  const api = pages([{ id: 1 }, { id: sentinel }], [{ id: 3 }]);
  const ui = pages<number | string>([3], [1], [sentinel]);
  await expectUiIdsMatchApi(api, ui, 'Bảng');
  await failure(() => expectUiIdsMatchApi(api, ui, 'Bảng', { ordered: true }), /thứ tự/);
  await failure(() => expectUiIdsMatchApi(api, pages([1, 2], [3]), 'Bảng'), /thiếu 1, thừa 1/);
  await failure(() => expectUiIdsMatchApi(api, pages([1, 3], [3]), 'Bảng'), /trùng/);
  await failure(() => expectUiIdsMatchApi(api, pages([1, 3]), 'Bảng'), /thiếu 1/);
});

it('gắn nhãn cố định cho lỗi đọc trang trực tiếp và lỗi từng phía', async () => {
  const broken = () => Promise.reject(new Error(sentinel));
  await failure(() => collectAllApiPages(broken, { label: 'Trạm' }), /^Trạm — Không đọc.*trang 1$/);
  await failure(
    () => expectUiIdsMatchApi(pages([sentinel], [sentinel]), pages([]), 'Trạm'),
    /^Trạm \(API\) — ID trùng ở trang 2$/,
  );
  await failure(
    () => expectUiIdsMatchApi(pages([]), broken, 'Trạm'),
    /^Trạm \(UI\) — Không đọc.*trang 1$/,
  );
});

it('kiểm cỡ trang UI độc lập với API, kể cả khi đủ ID', async () => {
  const api = pages([1, 2], [3]);
  const ui = pages([1], [2], [3]);
  await expectUiIdsMatchApi(api, ui, 'Trạm', { pageSize: 2, uiPageSize: 1 });
  await failure(
    () => expectUiIdsMatchApi(api, ui, 'Trạm', { pageSize: 2, uiPageSize: 2 }),
    /^Trạm \(UI\) — Sai số dòng trang 1$/,
  );
});
