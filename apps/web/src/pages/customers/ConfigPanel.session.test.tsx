import { act, screen } from '@testing-library/react';
import type { CustomerConfigDto } from '@vpm/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  blockShows,
  box,
  CLEAN,
  CONFIG_KEY,
  CONFIG_PATH,
  CONFLICT_TEXT,
  DRAFT,
  enabled,
  FIRST,
  firstIs,
  inBlock,
  isFormShown,
  LOCKED,
  OLD,
  OTHER,
  press,
  SAVE,
  SAVED_TEXT,
  setupConfig,
  withFirst,
} from '../../../test/helpers/customer-config';
import {
  advanceClock,
  apiError,
  hasButton,
  makeConfig,
  pageShows,
  settle,
  setupCustomerTests,
} from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { makeMe } from '../../../test/helpers/session';
import type { ConfigFormProps } from './ConfigForm';

/** Mọi props từng truyền cho biểu mẫu, để gọi lại callback của nháp trước. */
const formProps: ConfigFormProps[] = [];

vi.mock('./ConfigForm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ConfigForm')>();
  return {
    ...actual,
    ConfigForm: function Wrapped(props: ConfigFormProps) {
      formProps.push(props);
      return <actual.ConfigForm {...props} />;
    },
  };
});

/**
 * `late` khác `null` thì hook ghi cấu hình trả kết quả đó thay cho lõi ghi. `frozenScope` khác `null`
 * thì màn vẫn thấy thế hệ đó ở mọi lần dựng, còn `getScopeGeneration` đọc thế hệ thật.
 */
const hook = vi.hoisted(() => ({
  calls: 0,
  late: null as Promise<unknown> | null,
  frozenScope: null as number | null,
}));

vi.mock('../../queries/customers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../queries/customers')>();
  return {
    ...actual,
    useCustomerConfigMutation: (customerId: number) => {
      const handle = actual.useCustomerConfigMutation(customerId);
      return {
        ...handle,
        scopeGenAtRender: hook.frozenScope ?? handle.scopeGenAtRender,
        update: (params: Parameters<typeof handle.update>[0]) => {
          hook.calls += 1;
          return hook.late === null
            ? handle.update(params)
            : (hook.late as ReturnType<typeof handle.update>);
        },
      };
    },
  };
});

describe('10-11, cấu hình bị từ chối hoặc đổi phiên', () => {
  setupCustomerTests();
  beforeEach(() => {
    formProps.length = 0;
    hook.calls = 0;
    hook.late = null;
    hook.frozenScope = null;
  });

  describe.each([403, 404] as const)('getConfig trả %i', (status) => {
    const denial = apiError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND');
    const noAddress = () => ![OLD, DRAFT, OTHER, 'gui.1@example.com'].some(pageShows);

    it.each([
      ['clean', false],
      ['dirty', true],
    ] as const)(
      `10-11.S6a (${status}, %s): xóa cache và nháp ngay, khối khác còn, 0 GET tự phát, thử lại được`,
      async (_label, isDirty) => {
        const { state, refetch, makeDirty, queryClient, gets } = await setupConfig();
        if (isDirty) makeDirty();
        state.get = denial;
        await refetch();
        expectSafe(noAddress() && !isFormShown(), 'Không được còn địa chỉ nào');
        expect(queryClient.getQueryData(CONFIG_KEY) === undefined).toBe(true);
        expect([hasButton('Sửa thông tin'), hasButton('Thêm liên hệ')]).toEqual([true, true]);
        const before = gets(CONFIG_PATH).length;
        await settle();
        expect(gets(CONFIG_PATH).length).toBe(before);

        state.get = 'hold';
        press('Thử lại');
        await settle();
        expect(gets(CONFIG_PATH).length).toBe(before + 1);
        expectSafe(noAddress() && !isFormShown(), 'Đang thử lại không được hiện lại bản cũ');
        state.get = 'serve';
        await act(async () => {
          state.heldGet.resolve();
          await Promise.resolve();
        });
        await waitForSafe(() => isFormShown() && firstIs(OLD), 'Thử lại được thì dựng từ GET');
        expect(enabled()).toEqual(CLEAN);
      },
    );

    it(`10-11.S6f (${status}): thử lại mà lỗi 500 thì vẫn không hiện lại dữ liệu cũ`, async () => {
      const { state, refetch, makeDirty } = await setupConfig();
      makeDirty();
      state.get = denial;
      await refetch();
      state.get = apiError(500, 'INTERNAL_ERROR');
      press('Thử lại');
      await waitForSafe(() => blockShows('Máy chủ gặp sự cố'), 'Phải báo lỗi mới');
      expectSafe(noAddress() && !isFormShown(), 'Không được hiện lại dữ liệu cũ');
    });

    it.each([
      ['thành công', null],
      ['lỗi', apiError(500, 'INTERNAL_ERROR')],
      ['409', apiError(409, 'STALE_VERSION', { current_version: 2 })],
    ] as const)(
      `10-11.S6g (${status}): bị từ chối khi PUT đang chờ thì ẩn ngay, PUT trả %s cũng không dựng lại nháp hay báo gì`,
      async (_label, error) => {
        const { state, refetch, makeDirty } = await setupConfig();
        state.put = 'hold';
        makeDirty();
        press(SAVE);
        await settle();
        state.get = denial;
        await refetch();
        expectSafe(noAddress() && !isFormShown(), 'Phải ẩn địa chỉ trước khi PUT về');
        await act(async () => {
          if (error === null) state.heldPut.resolve();
          else state.heldPut.reject(error);
          await Promise.resolve();
        });
        await settle();
        expectSafe(
          noAddress() &&
            !isFormShown() &&
            !blockShows('Đã lưu') &&
            !blockShows('Máy chủ gặp sự cố') &&
            !blockShows(CONFLICT_TEXT),
          'PUT về muộn không được dựng lại nháp hay hiện thông báo',
        );
      },
    );

    it(`10-11.S6h (${status}): thử lại được khi PUT cũ chưa về thì thấy dữ liệu nhưng còn khóa, PUT về thì mở`, async () => {
      const { state, refetch, release, makeDirty } = await setupConfig();
      state.put = 'hold';
      makeDirty();
      press(SAVE);
      await settle();
      state.get = denial;
      await refetch();
      state.get = 'serve';
      press('Thử lại');
      await waitForSafe(() => isFormShown() && firstIs(OLD), 'Thử lại được thì thấy dữ liệu');
      expect(enabled()).toEqual(LOCKED);
      await release('heldPut');
      await waitForSafe(() => !box(FIRST).disabled && firstIs(DRAFT), 'PUT về thì theo bản mới');
      expect(enabled()).toEqual(CLEAN);
      expectSafe(!blockShows('Đã lưu'), 'Không được báo cho nháp đã bỏ');
    });

    it(`10-11.S6d (${status}): GET ngay sau ghi bị từ chối thì không còn báo đã lưu, kể cả khi đang thử lại`, async () => {
      const { state, makeDirty } = await setupConfig();
      state.getAfterPut = denial;
      makeDirty();
      press(SAVE);
      await waitForSafe(
        () => inBlock().queryByRole('button', { name: 'Thử lại' }) !== null,
        'Phải báo bị từ chối',
      );
      expectSafe(noAddress() && !blockShows('Đã lưu'), 'Không được còn địa chỉ hay báo đã lưu');
      state.get = 'hold';
      press('Thử lại');
      await settle();
      expectSafe(noAddress() && !blockShows(SAVED_TEXT), 'Đang thử lại cũng không được hiện lại');
    });
  });

  it.each([
    [
      'thành công',
      { status: 'succeeded', data: makeConfig(withFirst('muon@example.com')), writeCompletedAt: 1 },
    ],
    ['lỗi', { status: 'error', error: apiError(500, 'INTERNAL_ERROR') }],
    ['409', { status: 'error', error: apiError(409, 'STALE_VERSION', { current_version: 2 }) }],
  ] as const)(
    '10-11.S7b: hook ghi trả %s sau khi đổi thế hệ thì bỏ kết quả, không làm mới khóa của thế hệ mới',
    async (_label, result) => {
      const { session, makeDirty, queryClient, gets } = await setupConfig();
      // Màn chưa kịp thấy thế hệ mới, nên chỉ còn phép so sau `await` chặn được kết quả.
      hook.frozenScope = session.getScopeGeneration();
      const late = createDeferred<unknown>();
      hook.late = late.promise;
      makeDirty();
      press(SAVE);
      await settle();
      expect(hook.calls).toBe(1);
      session.bumpScopeGeneration();
      const before = gets(CONFIG_PATH).length;
      await act(async () => {
        late.resolve(result);
        await Promise.resolve();
      });
      await settle();
      expectSafe(
        queryClient.getQueryState(CONFIG_KEY)?.isInvalidated === false &&
          gets(CONFIG_PATH).length === before,
        'Kết quả của phiên cũ không được làm mới dữ liệu',
      );
      expectSafe(
        !pageShows('Đã lưu') &&
          !pageShows('muon@example.com') &&
          !pageShows('Máy chủ gặp sự cố') &&
          !pageShows(CONFLICT_TEXT) &&
          firstIs(DRAFT),
        'Kết quả của phiên cũ không được hiện',
      );
    },
  );

  it('10-11.S7c: đổi thế hệ thì nháp cũ mất ngay ở lần dựng kế tiếp', async () => {
    const { session, makeDirty } = await setupConfig();
    makeDirty();
    session.bumpScopeGeneration();
    act(() => session.update({}));
    expectSafe(!pageShows(DRAFT), 'Nháp của thế hệ trước không được còn');
  });

  describe.each([
    ['GET', 'heldGet'],
    ['PUT', 'heldPut'],
  ] as const)('phiên đổi khi %s đang chờ', (method, held) => {
    const LATE = 'muon@example.com';
    const NEXT = 'nguoi.moi@example.com';

    async function pending() {
      const view = await setupConfig();
      if (method === 'PUT') {
        view.state.put = 'hold';
        view.makeDirty();
        press(SAVE);
        await settle();
      } else {
        view.state.get = 'hold';
        view.editConfigElsewhere(20, withFirst(LATE));
        await view.refetch();
      }
      return view;
    }
    const nothingLeft = () => ![OLD, DRAFT, LATE, 'Đã lưu'].some(pageShows);

    it(`10-11.S7d (${method}): rút customer.manage thì mất cả khối, kết quả về muộn không hiện`, async () => {
      const { session, release, writes } = await pending();
      session.bumpScopeGeneration();
      act(() =>
        session.update({
          me: makeMe({ id: 5, roles: ['QL_MAU'], permissions: ['customer.view'] }),
        }),
      );
      expect(screen.queryByTestId('customer-config') === null).toBe(true);
      expectSafe(nothingLeft(), 'Không được còn địa chỉ');
      await release(held);
      await settle();
      expectSafe(nothingLeft(), 'Kết quả về muộn không được hiện');
      expect(writes().length).toBe(method === 'PUT' ? 1 : 0);
    });

    it(`10-11.S7e (${method}): đổi người thì người mới không thấy địa chỉ của người trước ở bất kỳ lần dựng nào`, async () => {
      const { session, state, configs, editConfigElsewhere, queryClient, writes } = await pending();
      const settleOld = state[held].resolve;
      formProps.length = 0;
      const next = makeMe({
        id: 6,
        roles: ['QL_MAU'],
        permissions: ['customer.view', 'customer.manage'],
      });
      // GET của người mới có cổng riêng, tách với GET hay PUT còn chờ của người trước.
      const heldNext = createDeferred<void>();
      state.get = 'hold';
      state.heldGet = heldNext;
      session.bumpScopeGeneration();
      act(() => session.update({ me: next, scopeSeq: 1 }));
      // Khối của người mới đã dựng, còn GET của họ vẫn bị giữ: chưa được có địa chỉ nào.
      await waitForSafe(
        () => screen.queryByTestId('customer-config') !== null,
        'Khối cấu hình của người mới phải dựng',
      );
      await settle();
      expectSafe(
        nothingLeft() && formProps.length === 0,
        'Người mới không được thấy địa chỉ của lần trước',
      );

      const answer = (resolve: () => void) =>
        act(async () => {
          advanceClock();
          resolve();
          await Promise.resolve();
        });
      editConfigElsewhere(20, withFirst(NEXT));
      await answer(heldNext.resolve);
      await waitForSafe(() => isFormShown() && firstIs(NEXT), 'Người mới phải tải được bản của họ');

      // Yêu cầu của người trước về sau cùng, GET mang nội dung khác, PUT thành công.
      configs.set(20, makeConfig(method === 'GET' ? withFirst(LATE) : {}));
      await answer(settleOld);
      await settle();
      const cached = queryClient.getQueryData<CustomerConfigDto>(['customers', 'getConfig', 6, 20]);
      expectSafe(
        firstIs(NEXT) && nothingLeft() && cached?.bank_notify_config.to.join() === NEXT,
        'Kết quả về muộn không được vào màn hay cache của người mới',
      );
      const drafts = JSON.stringify(formProps.map((item) => item.draft));
      expectSafe(
        ![OLD, DRAFT, LATE].some((value) => drafts.includes(value)),
        'Không lần dựng nào được có địa chỉ của người trước',
      );
      expect(writes().length).toBe(method === 'PUT' ? 1 : 0);
    });
  });
});
