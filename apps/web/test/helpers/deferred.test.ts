import { expect, it } from 'vitest';
import { createDeferred } from './deferred';

it('giữ GET chờ cho tới sau PUT và chuyển tiếp lỗi từ reject', async () => {
  const get = createDeferred<number>();
  const put = createDeferred<void>();
  const order: string[] = [];
  const read = get.promise.then((value) => {
    order.push('GET');
    return value;
  });
  const write = put.promise.then(() => order.push('PUT'));
  put.resolve();
  await write;
  expect(order).toEqual(['PUT']);
  get.resolve(7);
  await expect(read).resolves.toBe(7);
  expect(order).toEqual(['PUT', 'GET']);

  const failed = createDeferred<void>();
  const error = new Error('GET failed');
  failed.reject(error);
  await expect(failed.promise).rejects.toBe(error);
});
