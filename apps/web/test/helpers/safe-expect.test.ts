import { it } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from './deferred';
import { expectSafeEqual, expectSafeRejects, expectSafeThrow } from './safe-expect';

const sentinel = 'SENTINEL-9f3a';
const fixedMessage = 'Sai dữ liệu';

function rejectWithObject(reason: object) {
  const { promise, reject } = createDeferred<never>();
  reject(reason);
  return promise;
}

async function failure(run: () => unknown) {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    expectSafe(!message.includes(sentinel), 'Thông điệp để lộ dữ liệu');
    expectSafe(message === fixedMessage, 'Thông điệp phải đúng câu cố định');
    expectSafe(error instanceof Error && !('cause' in error), 'Lỗi không được kèm nguyên nhân gốc');
    return;
  }
  throw new Error('Ca đối chứng phải thất bại');
}

it('expectSafeEqual bỏ qua khóa undefined nhưng phát hiện khóa thừa trên mảng', async () => {
  expectSafeEqual({ a: 1, b: undefined }, { a: 1 }, fixedMessage);
  await failure(() => expectSafeEqual(Object.assign([1], { extra: 1 }), [1], fixedMessage));
  await failure(() => expectSafeEqual({ a: sentinel }, { a: 1 }, fixedMessage));
});

it('expectSafeThrow kiểm thông điệp và báo lỗi nếu hàm không ném hoặc ném sai', async () => {
  const failSave = () => {
    throw new Error('MOCK_STORAGE_FULL');
  };
  expectSafeThrow(failSave, /MOCK_STORAGE_FULL/, fixedMessage);
  await failure(() => expectSafeThrow(() => sentinel, /MOCK_STORAGE_FULL/, fixedMessage));
  await failure(() => expectSafeThrow(failSave, sentinel, fixedMessage));
});

it('expectSafeRejects chấp nhận object thường đủ trường và từ chối promise resolve', async () => {
  const shape = { status: 400, code: 'VALIDATION_FAILED' };
  await expectSafeRejects(rejectWithObject({ ...shape, extra: sentinel }), shape, fixedMessage);
  await failure(() => expectSafeRejects(Promise.resolve(sentinel), shape, fixedMessage));
});

it('expectSafeRejects kiểm cả giá trị và khóa thừa của details.missing ở lỗi 422', async () => {
  const statusAndCode = { status: 422, code: 'MISSING_SIGNATURES' };
  const shape = { ...statusAndCode, details: { missing: ['FIELD_ENG'] } };
  const rejectWith = (missing: string[]) =>
    rejectWithObject({ ...statusAndCode, details: { missing } });
  await expectSafeRejects(rejectWith(['FIELD_ENG']), shape, fixedMessage);
  await failure(() => expectSafeRejects(rejectWith([sentinel]), shape, fixedMessage));
  const extraKey = Object.assign(['FIELD_ENG'], { extra: sentinel });
  await failure(() => expectSafeRejects(rejectWith(extraKey), shape, fixedMessage));
});
