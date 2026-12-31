import type { Query, QueryClient } from '@tanstack/react-query';
import { act } from '@testing-library/react';
import { expect, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { canonicalJson, settle, type Captured } from './customers';
import { expectExactRequestsSince, type ExpectedRequest } from './email-reviews';

/**
 * Trợ giúp cho ca "GET cũ xong ở mạng rồi dữ liệu bị thu hồi" (#367). Mỗi lượt GET của mỗi khóa trả một
 * bản khác nhau, đặt tên `<khóa>#<lượt>`: `#1` bản đầu, `#2` GET muộn, `#3` bản mới sau thu hồi. Mọi
 * phép kiểm so tên bản, nên ca đỏ chỉ in tên, không in dữ liệu thư.
 */
export type LabelOf = (data: unknown) => string;

/** So đủ mọi trường với từng bản đã biết. Khác một trường cũng là `bản lạ`. */
export function createLabeler(copies: Record<string, unknown>): LabelOf {
  const names = new Map(Object.entries(copies).map(([name, copy]) => [canonicalJson(copy), name]));
  expectSafe(names.size === Object.keys(copies).length, 'Mỗi bản dữ liệu phải khác mọi bản kia');
  return (data) => (data === undefined ? 'trống' : (names.get(canonicalJson(data)) ?? 'bản lạ'));
}

/**
 * Giữ GET ở đúng khe: mạng đã trả xong nên hủy không còn tác dụng, `Query` chưa kịp ghi. `write` là lúc
 * `Query` đó ghi. Không đếm nhịp, nên ca không phụ thuộc số bước bất đồng bộ của thư viện.
 */
export function holdWrite(query: Query): { isHeld: () => boolean; write: () => void } {
  let write: (() => void) | undefined;
  const spy = vi.spyOn(query, 'setData').mockImplementation((data, options) => {
    // Chỉ giữ lần ghi của GET này.
    spy.mockRestore();
    write = () => void query.setData(data, options);
    return data;
  });
  return {
    isHeld: () => write !== undefined,
    write: () => {
      expectSafe(write !== undefined, 'GET cũ phải đã xong ở mạng và đang chờ ghi');
      write!();
    },
  };
}

/** Bản đang nằm trong cache của từng khóa. */
export function readCache(
  client: QueryClient,
  keys: Record<string, readonly unknown[]>,
  labelOf: LabelOf,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(keys).map(([name, queryKey]) => {
      const query = client.getQueryCache().find({ queryKey, exact: true });
      return [name, query === undefined ? 'mất khóa' : labelOf(query.state.data)];
    }),
  );
}

/** Đọc lại mọi khóa đang có người xem, giữ từng GET ở khe giữa mạng và lúc ghi. */
export async function holdLateGets(
  client: QueryClient,
  keys: Record<string, readonly unknown[]>,
  labelOf: LabelOf,
) {
  const entries = Object.entries(keys).map(([name, queryKey]) => {
    const query = client.getQueryCache().find({ queryKey, exact: true });
    expectSafe((query?.observers.length ?? 0) > 0, 'Khóa cần giữ phải đang có người xem');
    return { name, query: query!, observers: query!.observers.slice(), held: holdWrite(query!) };
  });
  await act(async () => {
    for (const { query } of entries) {
      query.fetch(undefined, { cancelRefetch: true }).catch(() => undefined);
    }
    await Promise.resolve();
  });
  await settle();
  expect(entries.filter(({ held }) => !held.isHeld()).map(({ name }) => name)).toEqual([]);

  /** `Query` có từ trước lượt thu hồi đang giữ bản nào, đã ghi mấy lần. */
  const expectWrites = (round: 1 | 2) =>
    expect(
      entries.map(({ name, query: { state } }) => [
        name,
        labelOf(state.data),
        state.dataUpdateCount,
      ]),
    ).toEqual(entries.map(({ name }) => [name, `${name}#${round}`, round]));

  return {
    cache: () => readCache(client, keys, labelOf),
    /** Observer có từ trước lượt thu hồi. Cùng khóa mà thấy khác nhau thì hiện đủ. */
    observers: () =>
      Object.fromEntries(
        entries.map(({ name, observers }) => [
          name,
          [...new Set(observers.map((observer) => labelOf(observer.getCurrentResult().data)))].join(
            ' | ',
          ),
        ]),
      ),
    /** Thả lần ghi của mọi GET muộn. */
    release: () => {
      expectWrites(1);
      for (const { held } of entries) held.write();
    },
    /** Đối chứng, gọi sau `release`: từng GET muộn đã ghi đúng bản của nó, đúng một lần. */
    expectLateWritten: () => expectWrites(2),
  };
}

/** Chạy `run` ngay trước lần làm mới đầu tiên, tức là khi lượt dọn vừa xong, trong cùng nhịp. */
export function beforeFirstRefresh(client: QueryClient, run: () => void): void {
  const invalidate = client.invalidateQueries.bind(client);
  const spy = vi.spyOn(client, 'invalidateQueries').mockImplementation((...args) => {
    spy.mockRestore();
    run();
    return invalidate(...args);
  });
}

/** Đúng tập yêu cầu, gồm phương thức, đường dẫn, tham số, thân và số lần. Không xét thứ tự gửi. */
export function expectRequestSet(
  actual: readonly Captured[],
  expected: readonly ExpectedRequest[],
  message: string,
): void {
  const sorted = <T>(items: readonly T[]) =>
    items.toSorted((a, b) => (canonicalJson(a) < canonicalJson(b) ? -1 : 1));
  expectExactRequestsSince(sorted(actual), 0, sorted(expected), message);
}
