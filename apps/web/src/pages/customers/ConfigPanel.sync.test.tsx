import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen } from '@testing-library/react';
import type { CustomerConfigDto } from '@vpm/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  blockShows,
  box,
  CONFIG_KEY,
  CONFIG_PATH,
  configButton,
  CONFLICT_TEXT,
  DISCARD,
  event,
  inBlock,
  isFormShown,
  press,
  renderConfig,
  renderLoadedConfig,
  SAVE,
  SAVED_TEXT,
  typeIn,
} from '../../../test/helpers/customer-config';
import {
  advanceClock,
  apiError,
  clickReady,
  DEFAULT_CONFIG,
  EDIT_KINDS,
  hasButton,
  makeConfig,
  noDialog,
  NOT_HANDLED,
  pageShows,
  refetchInBackground,
  saveButton,
  settle,
  setupCustomerTests,
  type,
  type MockOptions,
} from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { makeMe } from '../../../test/helpers/session';
import type { ConfigFormProps } from './ConfigForm';

/** Mọi props từng truyền cho biểu mẫu, để gọi lại callback của nháp trước. */
const formProps: ConfigFormProps[] = [];
const lastForm = () => formProps.at(-1)!;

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

/** `late` khác `null` thì hook ghi cấu hình trả kết quả đó thay cho lõi ghi. */
const hook = vi.hoisted(() => ({ calls: 0, late: null as Promise<unknown> | null }));

vi.mock('../../queries/customers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../queries/customers')>();
  return {
    ...actual,
    useCustomerConfigMutation: (customerId: number) => {
      const handle = actual.useCustomerConfigMutation(customerId);
      return {
        ...handle,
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

const FIRST = 'Địa chỉ nhận 1';
const DRAFT = 'nhap@example.com';
const OTHER = 'nguoi.khac@example.com';
const OLD = 'nhan.1@example.com';
const RELOAD_FAILED = 'nhưng chưa tải lại được dữ liệu.';
const [, BRANCH] = EDIT_KINDS;

const withFirst = (value: string): Partial<CustomerConfigDto> => ({
  bank_notify_config: { ...makeConfig().bank_notify_config, to: [value] },
});
const isGet = ({ method, path }: { method: string; path: string }) =>
  method === 'GET' && path === CONFIG_PATH;
const isPut = ({ method, path }: { method: string; path: string }) =>
  method === 'PUT' && path === CONFIG_PATH;
const firstIs = (value: string) => box(FIRST).value === value;

/** Ô nhập, công tắc, thêm, xóa, Lưu, Bỏ thay đổi: cái nào đang bấm được. */
const enabled = () => ({
  field: !box(FIRST).disabled,
  toggle: !event('Tạo mới').disabled,
  add: !configButton('Thêm địa chỉ nhận').disabled,
  remove: !configButton('Xóa địa chỉ nhận 1').disabled,
  save: !(
    inBlock().queryByRole<HTMLButtonElement>('button', { name: SAVE }) ??
    configButton('Đang lưu...')
  ).disabled,
  discard: !configButton(DISCARD).disabled,
});
const EDITABLE = { field: true, toggle: true, add: true, remove: true };
const CLEAN = { ...EDITABLE, save: false, discard: false };
const DIRTY = { ...EDITABLE, save: true, discard: true };
const LOCKED = {
  field: false,
  toggle: false,
  add: false,
  remove: false,
  save: false,
  discard: false,
};

/** Máy chủ giả điều khiển được: GET trả, giữ hay lỗi, và giữ PUT. */
function control() {
  const state = {
    get: 'serve' as 'serve' | 'same-time' | 'hold' | Error,
    /** Áp cho GET kể từ lúc nhận PUT. */
    getAfterPut: null as 'same-time' | 'hold' | Error | null,
    put: 'serve' as 'serve' | 'hold' | Error,
    heldGet: createDeferred<void>(),
    heldPut: createDeferred<void>(),
  };
  const handler: MockOptions['handler'] = (request, serve) => {
    if (isPut(request)) {
      if (state.getAfterPut !== null) state.get = state.getAfterPut;
      if (state.put instanceof Error) throw state.put;
      return state.put === 'hold' ? state.heldPut.promise.then(serve) : NOT_HANDLED;
    }
    if (isGet(request)) {
      if (state.get instanceof Error) throw state.get;
      if (state.get === 'hold') return state.heldGet.promise.then(serve);
      return state.get === 'same-time' ? serve() : NOT_HANDLED;
    }
    // GET khác không được đẩy giờ khi đang cần cùng mốc.
    return request.method === 'GET' && state.get === 'same-time' ? serve() : NOT_HANDLED;
  };
  return { state, handler };
}

async function setup(options: MockOptions = {}) {
  const { state, handler } = control();
  const view = await renderLoadedConfig({ handler, ...options });
  const refetch = async () => {
    act(() => refetchInBackground(view.queryClient, CONFIG_KEY));
    await settle();
  };
  const release = (which: 'heldGet' | 'heldPut') =>
    act(async () => {
      advanceClock();
      state[which].resolve();
      await Promise.resolve();
    });
  const makeDirty = () => typeIn(FIRST, DRAFT);
  return { ...view, state, refetch, release, makeDirty };
}

describe('10-14, vòng đời nháp cấu hình', () => {
  setupCustomerTests();
  beforeEach(() => {
    formProps.length = 0;
    hook.calls = 0;
    hook.late = null;
  });
  afterEach(() => onlineManager.setOnline(true));

  it('10-14.4 (loading, load_failed): GET đầu lỗi thì báo lỗi, bấm thử lại về đang tải, tải được thì dựng nháp', async () => {
    const { state, handler } = control();
    state.get = apiError(500, 'INTERNAL_ERROR');
    const { gets } = await renderConfig({ handler });
    await waitForSafe(() => inBlock().queryByRole('alert') !== null, 'Phải báo lỗi tải');
    expect(isFormShown()).toBe(false);
    const before = gets(CONFIG_PATH).length;
    state.get = 'hold';
    press('Thử lại');
    await settle();
    expect(gets(CONFIG_PATH).length).toBe(before + 1);
    expect(isFormShown()).toBe(false);
    await act(async () => {
      state.heldGet.resolve();
      await Promise.resolve();
    });
    await waitForSafe(isFormShown, 'Tải được thì phải dựng nháp');
    expect(enabled()).toEqual(CLEAN);
  });

  it('10-14.5 (load_failed): mất mạng ngay lần tải đầu thì không hiện như đang tải, có mạng thì tải được', async () => {
    let cut = false;
    const { gets } = await renderConfig({
      handler: ({ method, path }) => {
        // Chi tiết khách hàng tải xong thì mới có khối, nên ngắt mạng đúng lúc đó, một lần.
        if (method === 'GET' && path === '/customers/20' && !cut) {
          cut = true;
          onlineManager.setOnline(false);
        }
        return NOT_HANDLED;
      },
    });
    await settle();
    expect(gets(CONFIG_PATH).length).toBe(0);
    expectSafe(blockShows('Chưa tải được cấu hình.'), 'Phải báo chưa tải được');
    act(() => onlineManager.setOnline(true));
    await waitForSafe(isFormShown, 'Có mạng lại thì phải tải được');
  });

  it('10-14.6 (clean): đã lưu và chưa đổi gì thì Lưu và Bỏ thay đổi đều khóa', async () => {
    const { writes } = await setup();
    expect(enabled()).toEqual(CLEAN);
    act(() => lastForm().onSave(lastForm().draftSeq));
    await settle();
    expect(writes().length).toBe(0);
  });

  it('10-14.7 (clean → dirty → clean): sửa thì mở Lưu, sửa về như cũ thì khóa lại', async () => {
    const { makeDirty } = await setup();
    makeDirty();
    expect(enabled()).toEqual(DIRTY);
    typeIn(FIRST, OLD);
    expect(enabled()).toEqual(CLEAN);
  });

  it('10-14.8 (clean): GET nền mang bản mới thì dựng lại nháp và bản gốc', async () => {
    const { editConfigElsewhere, refetch, writes } = await setup();
    editConfigElsewhere(20, withFirst(OTHER));
    await refetch();
    expectSafe(firstIs(OTHER), 'Nháp phải theo bản mới');
    expect(enabled()).toEqual(CLEAN);
    typeIn(FIRST, DRAFT);
    press(SAVE);
    await waitForSafe(() => writes().length === 1, 'Phải gửi một PUT');
    expect(writes()[0]!.body['base_version']).toBe(2);
  });

  it.each([
    ['clean', false],
    ['dirty', true],
  ] as const)(
    '10-14.9 (%s): GET nền lỗi 500 thì giữ nháp, có dải lỗi, Tải lại chỉ thêm một GET',
    async (_label, isDirty) => {
      const { state, refetch, makeDirty, gets, writes } = await setup();
      if (isDirty) makeDirty();
      const expected = isDirty ? DRAFT : OLD;
      state.get = apiError(500, 'INTERNAL_ERROR');
      await refetch();
      expectSafe(
        firstIs(expected) && blockShows('Máy chủ gặp sự cố'),
        'Phải giữ nháp và báo lỗi tải',
      );
      expect(enabled()).toEqual(isDirty ? DIRTY : CLEAN);
      state.get = 'serve';
      const before = gets(CONFIG_PATH).length;
      press('Tải lại');
      await waitForSafe(() => inBlock().queryByRole('alert') === null, 'Tải được thì hết dải lỗi');
      expect([gets(CONFIG_PATH).length, writes().length]).toEqual([before + 1, 0]);
      expectSafe(firstIs(expected), 'Nháp phải giữ nguyên');
    },
  );

  it('10-14.10, 10-11.S1 (dirty): GET nền mang bản mới thì giữ nháp và bản gốc, Lưu gửi phiên bản gốc', async () => {
    const { editConfigElsewhere, refetch, makeDirty, writes } = await setup();
    makeDirty();
    const other = box('Địa chỉ nhận 2');
    editConfigElsewhere(20, withFirst(OTHER));
    await refetch();
    expectSafe(
      firstIs(DRAFT) && box('Địa chỉ nhận 2') === other && !blockShows(OTHER),
      'Nháp phải giữ nguyên',
    );
    press(SAVE);
    await waitForSafe(() => writes().length === 1, 'Phải gửi một PUT');
    expect(writes()[0]!.body['base_version']).toBe(1);
  });

  it('10-11.S1d: GET nền lỗi 500 khi đang sửa thì vẫn lưu được', async () => {
    const { state, refetch, makeDirty, writes } = await setup();
    makeDirty();
    state.get = apiError(500, 'INTERNAL_ERROR');
    await refetch();
    state.get = 'serve';
    press(SAVE);
    await waitForSafe(() => blockShows(SAVED_TEXT), 'Phải lưu được');
    expect(writes().length).toBe(1);
  });

  it('10-14.11 (dirty): Bỏ thay đổi đưa về bản gốc, kể cả dòng và công tắc, 0 lệnh ghi', async () => {
    const { editConfigElsewhere, refetch, makeDirty, writes } = await setup();
    makeDirty();
    press('Xóa địa chỉ nhận 3');
    press('Thêm quy tắc');
    fireEvent.click(event('Tạm dừng'));
    editConfigElsewhere(20, withFirst(OTHER));
    await refetch();
    press(DISCARD);
    expectSafe(
      firstIs(OLD) && box('Địa chỉ nhận 3').value === 'nhan.3@example.com',
      'Phải về đúng bản gốc của nháp',
    );
    expect([event('Tạm dừng').checked, inBlock().getAllByRole('combobox').length]).toEqual([
      false,
      3,
    ]);
    expect([enabled(), writes().length]).toEqual([CLEAN, 0]);
  });

  it('10-14.12: Bỏ thay đổi xóa cả lỗi của nháp cũ', async () => {
    await setup();
    typeIn(FIRST, 'sai-dinh-dang');
    press(SAVE);
    expectSafe(blockShows('Email không đúng định dạng.'), 'Phải có lỗi trước khi bỏ');
    press(DISCARD);
    expectSafe(!blockShows('Email không đúng định dạng.'), 'Lỗi của nháp cũ phải mất');
  });

  it('10-14.13 (writing): đang lưu thì khóa mọi thao tác, GET nền không đổi nháp', async () => {
    const { state, editConfigElsewhere, refetch, release, makeDirty, writes } = await setup();
    state.put = 'hold';
    makeDirty();
    press(SAVE);
    await settle();
    expect(enabled()).toEqual(LOCKED);
    act(() => {
      const { draftSeq, onSave, onDiscard, onChange } = lastForm();
      onSave(draftSeq);
      onDiscard(draftSeq);
      onChange(draftSeq, (draft) => ({ ...draft, to: [] }));
    });
    editConfigElsewhere(20, withFirst(OTHER));
    await refetch();
    expectSafe(firstIs(DRAFT), 'Đang ghi thì nháp phải giữ nguyên');
    state.get = apiError(500, 'INTERNAL_ERROR');
    await refetch();
    expectSafe(
      firstIs(DRAFT) && !blockShows('Máy chủ gặp sự cố'),
      'GET lỗi khi đang ghi không được áp vào khối',
    );
    state.get = 'serve';
    await release('heldPut');
    await settle();
    expect(writes().length).toBe(1);
  });

  it('10-14.14 (writing → dirty): PUT lỗi thì về đang sửa, bản gốc vẫn là bản lúc sửa', async () => {
    const { state, editConfigElsewhere, refetch, makeDirty, writes } = await setup();
    const heldPut = createDeferred<never>();
    hook.late = heldPut.promise.catch((error: unknown) => ({ status: 'error', error }));
    makeDirty();
    press(SAVE);
    editConfigElsewhere(20, withFirst(OTHER));
    await refetch();
    await act(async () => {
      heldPut.reject(apiError(500, 'INTERNAL_ERROR'));
      await Promise.resolve();
    });
    await waitForSafe(() => !configButton(SAVE).disabled, 'Lỗi xong phải mở lại nút');
    expect(enabled()).toEqual(DIRTY);
    expectSafe(firstIs(DRAFT), 'Phải giữ nháp');
    hook.late = null;
    state.put = 'serve';
    press(SAVE);
    await waitForSafe(() => writes().length === 1, 'Phải gửi lại được');
    expect(writes()[0]!.body['base_version']).toBe(1);
  });

  it('10-14.15 (writing → clean): lưu bộ mặc định bị lỗi thì về chưa sửa, vẫn lưu lại được', async () => {
    const { state, writes } = await setup({ configs: {} });
    state.put = apiError(429, 'RATE_LIMITED', { reason: 'LOCK_TIMEOUT' });
    press(SAVE);
    await waitForSafe(() => blockShows('Hệ thống đang bận'), 'Phải báo lỗi');
    expect([configButton(SAVE).disabled, configButton(DISCARD).disabled]).toEqual([false, true]);
    state.put = 'serve';
    press(SAVE);
    await waitForSafe(() => pageShows(SAVED_TEXT), 'Phải lưu lại được');
    expect(writes().length).toBe(2);
  });

  it('10-14.16 (awaiting_reload): chưa tải lại xong thì khóa và hiện nháp vừa lưu, tải xong thì dựng lại từ GET', async () => {
    const { state, editConfigElsewhere, release, makeDirty, writes } = await setup();
    state.getAfterPut = 'hold';
    makeDirty();
    press(SAVE);
    await waitForSafe(() => blockShows(SAVED_TEXT), 'Phải báo đã lưu');
    expect(enabled()).toEqual(LOCKED);
    expectSafe(firstIs(DRAFT), 'Phải hiện nháp vừa lưu');
    // Người khác lưu tiếp trước khi GET về.
    editConfigElsewhere(20, withFirst(OTHER));
    await release('heldGet');
    await waitForSafe(() => firstIs(OTHER), 'Phải dựng lại từ GET');
    expect(enabled()).toEqual(CLEAN);
    state.get = 'serve';
    typeIn(FIRST, DRAFT);
    press(SAVE);
    await waitForSafe(() => writes().length === 2, 'Phải lưu tiếp được');
    expect(writes()[1]!.body['base_version']).toBe(3);
  });

  it('10-14.17, 10-11.S5b (awaiting_reload): GET sau ghi lỗi thì giữ nguyên, Tải lại chỉ thêm một GET, không gọi lại hook ghi', async () => {
    const { state, makeDirty, gets, writes } = await setup();
    state.getAfterPut = apiError(500, 'INTERNAL_ERROR');
    makeDirty();
    press(SAVE);
    await waitForSafe(
      () => blockShows(`Đã lưu "Cấu hình khách hàng", ${RELOAD_FAILED}`),
      'Phải nói rõ đã lưu nhưng chưa tải lại được',
    );
    expect(enabled()).toEqual(LOCKED);
    expectSafe(firstIs(DRAFT), 'Phải hiện nháp vừa lưu');
    state.get = 'serve';
    const before = gets(CONFIG_PATH).length;
    press('Tải lại');
    await waitForSafe(() => blockShows(SAVED_TEXT), 'Tải được thì chỉ còn báo đã lưu');
    await waitForSafe(() => !box(FIRST).disabled, 'Tải được thì phải mở khóa');
    expect([hook.calls, gets(CONFIG_PATH).length, writes().length]).toEqual([1, before + 1, 1]);
  });

  it('10-11.S5a: bản tải về cùng mốc với lần ghi thì chưa mở khóa, mới hơn mới mở', async () => {
    const { state, makeDirty, writes } = await setup();
    state.getAfterPut = 'same-time';
    makeDirty();
    press(SAVE);
    await waitForSafe(() => blockShows(RELOAD_FAILED), 'Cùng mốc thì phải báo chưa tải lại được');
    expect(enabled()).toEqual(LOCKED);
    state.get = 'serve';
    press('Tải lại');
    await waitForSafe(() => !box(FIRST).disabled, 'Bản mới hơn mốc ghi thì phải mở khóa');
    expect(writes().length).toBe(1);
  });

  it('10-11.S5c: rời màn khi còn chờ tải lại, quay lại mà GET vẫn lỗi thì không hiện bản cũ, tải được thì mở', async () => {
    const { state, makeDirty, router, writes } = await setup();
    state.getAfterPut = apiError(500, 'INTERNAL_ERROR');
    makeDirty();
    press(SAVE);
    await waitForSafe(() => blockShows(RELOAD_FAILED), 'Phải đang chờ tải lại');
    act(() => router().navigate('/no-access'));
    await waitForSafe(() => screen.queryByTestId('customer-config') === null, 'Phải rời màn');
    act(() => router().navigate('/khach-hang/20'));
    await screen.findByTestId('customer-config');
    await waitForSafe(
      () => blockShows('Đã lưu, nhưng chưa tải lại được dữ liệu.'),
      'Quay lại vẫn phải báo chưa tải lại được',
    );
    expectSafe(!blockShows(OLD) && !isFormShown(), 'Không được dựng nháp từ bản cũ');
    state.get = 'serve';
    press('Tải lại');
    await waitForSafe(() => isFormShown() && firstIs(DRAFT), 'Tải được thì dựng từ bản mới');
    expect([enabled(), writes().length]).toEqual([CLEAN, 1]);
  });

  const NO_CONFIG: Record<number, CustomerConfigDto> = {};
  const SAVED_CONFIG: Record<number, CustomerConfigDto> = { 20: makeConfig() };

  describe.each([
    ['đã lưu', SAVED_CONFIG, 1, 2],
    ['chưa lưu lần nào', NO_CONFIG, null, 1],
  ] as const)('10-11.S3, cấu hình %s', (_label, configs, baseVersion, nextVersion) => {
    const editFirst = () => {
      if (baseVersion === null) press('Thêm địa chỉ nhận');
      typeIn(FIRST, DRAFT);
    };

    async function conflict(getAfterPut: 'hold' | Error) {
      const view = await setup({ configs });
      editFirst();
      view.editConfigElsewhere(20, withFirst(OTHER));
      view.state.getAfterPut = getAfterPut;
      press(SAVE);
      await waitForSafe(() => blockShows(CONFLICT_TEXT), 'Phải có câu báo xung đột');
      view.state.getAfterPut = null;
      return view;
    }

    it('10-11.S3a, 10-14.18 (conflict): đúng một PUT, giữ nháp, khóa mọi nút, chưa cho lấy bản cũ', async () => {
      const { writes } = await conflict('hold');
      expect(writes().map((item) => item.body['base_version'])).toEqual([baseVersion]);
      expect(enabled()).toEqual(LOCKED);
      expect(configButton('Tải bản mới').disabled).toBe(true);
      expectSafe(firstIs(DRAFT), 'Phải giữ nháp');
    });

    it('10-11.S3b, 10-14.19 (conflict): GET về không đổi nháp, tải bản mới thì phải sửa một ô mới lưu được', async () => {
      const { writes, state, release } = await conflict('hold');
      state.get = 'serve';
      await release('heldGet');
      await waitForSafe(() => !configButton('Tải bản mới').disabled, 'GET về thì mở nút');
      expectSafe(firstIs(DRAFT), 'GET về không được đổi nháp');
      press('Tải bản mới');
      expectSafe(firstIs(OTHER) && !blockShows(CONFLICT_TEXT), 'Phải theo bản mới');
      expect(enabled()).toEqual(CLEAN);
      typeIn(FIRST, 'sua.lai@example.com');
      press(SAVE);
      await waitForSafe(() => blockShows(SAVED_TEXT), 'Phải lưu được');
      const last = writes().at(-1)!.body;
      expect([writes().length, last['base_version']]).toEqual([2, nextVersion]);
      expectSafe(
        JSON.stringify(last).includes('sua.lai@example.com') &&
          !JSON.stringify(last).includes(DRAFT),
        'PUT thứ hai phải theo bản mới và ô vừa sửa',
      );
    });

    it('10-11.S3c, 10-14.20 (conflict): GET sau 409 lỗi thì giữ nháp, vẫn khóa, tải lại được', async () => {
      const { state, writes } = await conflict(apiError(500, 'INTERNAL_ERROR'));
      await waitForSafe(() => blockShows('Chưa tải được bản mới.'), 'Phải báo chưa tải được');
      expect(enabled()).toEqual(LOCKED);
      expectSafe(firstIs(DRAFT), 'Phải giữ nháp');
      state.get = 'serve';
      press('Tải lại');
      await waitForSafe(
        () => inBlock().queryByRole('button', { name: 'Tải bản mới' }) !== null,
        'Tải lại được thì có bản mới',
      );
      await waitForSafe(() => !configButton('Tải bản mới').disabled, 'Phải lấy được bản mới');
      expect(writes().length).toBe(1);
    });
  });

  it('10-11.S4a: bấm Lưu hai lần liền thì chỉ một lệnh ghi', async () => {
    const { state, release, makeDirty, writes } = await setup();
    state.put = 'hold';
    makeDirty();
    const { onSave, draftSeq } = lastForm();
    act(() => {
      onSave(draftSeq);
      onSave(draftSeq);
    });
    expect(hook.calls).toBe(1);
    await release('heldPut');
    await waitForSafe(() => blockShows(SAVED_TEXT), 'Phải lưu xong');
    expect(writes().length).toBe(1);
  });

  it.each([
    ['onSave', (form: ConfigFormProps) => form.onSave(form.draftSeq)],
    ['onDiscard', (form: ConfigFormProps) => form.onDiscard(form.draftSeq)],
    [
      'onChange',
      (form: ConfigFormProps) =>
        form.onChange(form.draftSeq, (draft) => ({ ...draft, to: draft.to.slice(1) })),
    ],
  ] as const)(
    '10-11.S4d: %s của nháp đã bỏ không có tác dụng với nháp mới',
    async (_label, call) => {
      const { makeDirty } = await setup();
      makeDirty();
      const stale = lastForm();
      press(DISCARD);
      typeIn(FIRST, 'nhap.moi@example.com');
      act(() => call(stale));
      await settle();
      expectSafe(firstIs('nhap.moi@example.com'), 'Nháp mới phải giữ nguyên');
      expect([hook.calls, enabled()]).toEqual([0, DIRTY]);
    },
  );

  it('10-11.S4f: "Tải bản mới" của nháp trước không gỡ xung đột của nháp này', async () => {
    const { editConfigElsewhere, makeDirty } = await setup();
    const conflictOnce = async () => {
      makeDirty();
      editConfigElsewhere(20, { d10_review_rules: [] });
      press(SAVE);
      await waitForSafe(
        () =>
          blockShows(CONFLICT_TEXT) &&
          inBlock().queryByRole('button', { name: 'Tải bản mới' }) !== null &&
          !configButton('Tải bản mới').disabled,
        'Phải đang có xung đột và bản mới',
      );
    };
    await conflictOnce();
    const stale = lastForm();
    press('Tải bản mới');
    await conflictOnce();
    act(() => stale.onLoadLatest(stale.draftSeq, makeConfig()));
    expectSafe(blockShows(CONFLICT_TEXT) && firstIs(DRAFT), 'Xung đột và nháp phải còn');
  });

  it('10-11.S4g: cache vừa bị xóa mà khối chưa kịp ẩn thì bấm Lưu không gửi lệnh', async () => {
    const { queryClient, makeDirty } = await setup();
    makeDirty();
    const { onSave, draftSeq } = lastForm();
    act(() => {
      queryClient.removeQueries({ queryKey: CONFIG_KEY, exact: true });
      onSave(draftSeq);
    });
    await settle();
    expect(hook.calls).toBe(0);
  });

  it('10-11.S4k: lõi ghi trả busy thì giữ nháp, không báo đã lưu, bấm lại được', async () => {
    const { makeDirty } = await setup();
    hook.late = Promise.resolve({ status: 'busy' });
    makeDirty();
    press(SAVE);
    await settle();
    expectSafe(firstIs(DRAFT) && !blockShows('Đã lưu'), 'Phải giữ nháp, không báo đã lưu');
    expect(enabled()).toEqual(DIRTY);
  });

  it('10-11.S4c: rời màn khi đang ghi thì vẫn làm mới, quay lại thấy bản mới và không có thông báo', async () => {
    const { state, release, makeDirty, router, gets } = await setup();
    state.put = 'hold';
    makeDirty();
    press(SAVE);
    await settle();
    act(() => router().navigate('/no-access'));
    await waitForSafe(() => screen.queryByTestId('customer-config') === null, 'Phải rời màn');
    const before = gets(CONFIG_PATH).length;
    await release('heldPut');
    act(() => router().navigate('/khach-hang/20'));
    await waitForSafe(
      () => screen.queryByTestId('customer-config') !== null && isFormShown() && firstIs(DRAFT),
      'Quay lại phải thấy bản mới',
    );
    expectSafe(!blockShows('Đã lưu'), 'Màn mới không được báo của lượt trước');
    expect(gets(CONFIG_PATH).length > before).toBe(true);
  });

  it('10-11.S2f: đổi khách hàng khi đang sửa thì bỏ nháp, quay lại thấy bản gốc', async () => {
    const { makeDirty, router } = await setup({
      configs: { 20: makeConfig(), 21: makeConfig(withFirst(OTHER)) },
    });
    makeDirty();
    act(() => router().navigate('/khach-hang/21'));
    await waitForSafe(
      () => screen.queryByTestId('customer-config') !== null && isFormShown() && firstIs(OTHER),
      'Phải hiện cấu hình của khách hàng kia',
    );
    expectSafe(!pageShows(DRAFT) && !pageShows(OLD), 'Không được còn nháp của khách hàng trước');
    act(() => router().navigate('/khach-hang/20'));
    await waitForSafe(
      () => screen.queryByTestId('customer-config') !== null && isFormShown() && firstIs(OLD),
      'Quay lại phải là bản gốc',
    );
    expect(enabled()).toEqual(CLEAN);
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
        const { state, refetch, makeDirty, queryClient, gets } = await setup();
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
      const { state, refetch, makeDirty } = await setup();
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
        const { state, refetch, makeDirty } = await setup();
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
      const { state, refetch, release, makeDirty } = await setup();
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
      const { state, makeDirty } = await setup();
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
      const { session, makeDirty, queryClient, gets } = await setup();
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
          !pageShows(CONFLICT_TEXT),
        'Kết quả của phiên cũ không được hiện',
      );
    },
  );

  it('10-11.S7c: đổi thế hệ thì nháp cũ mất ngay ở lần dựng kế tiếp', async () => {
    const { session, makeDirty } = await setup();
    makeDirty();
    session.bumpScopeGeneration();
    act(() => session.update({}));
    expectSafe(!pageShows(DRAFT), 'Nháp của thế hệ trước không được còn');
  });

  describe.each([
    ['GET', 'heldGet'],
    ['PUT', 'heldPut'],
  ] as const)('phiên đổi khi %s đang chờ', (method, held) => {
    async function pending() {
      const view = await setup();
      if (method === 'PUT') {
        view.state.put = 'hold';
        view.makeDirty();
        press(SAVE);
        await settle();
      } else {
        view.state.get = 'hold';
        view.editConfigElsewhere(20, withFirst('muon@example.com'));
        await view.refetch();
      }
      return view;
    }
    const nothingLeft = () => ![OLD, DRAFT, 'muon@example.com', 'Đã lưu'].some(pageShows);

    it(`10-11.S7d (${method}): rút customer.manage thì mất cả khối, kết quả về muộn không hiện`, async () => {
      const { session, release, writes } = await pending();
      session.bumpScopeGeneration();
      act(() =>
        session.update({
          me: makeMe({ id: 5, roles: ['QL_MAU'], permissions: ['customer.view'] }),
        }),
      );
      expect(screen.queryByTestId('customer-config')).toBe(null);
      expectSafe(nothingLeft(), 'Không được còn địa chỉ');
      await release(held);
      await settle();
      expectSafe(nothingLeft(), 'Kết quả về muộn không được hiện');
      expect(writes().length).toBe(method === 'PUT' ? 1 : 0);
    });

    it(`10-11.S7e (${method}): đổi người thì người mới không thấy địa chỉ của người trước ở bất kỳ lần dựng nào`, async () => {
      const { session, state, release } = await pending();
      formProps.length = 0;
      const next = makeMe({
        id: 6,
        roles: ['QL_MAU'],
        permissions: ['customer.view', 'customer.manage'],
      });
      state.get = 'hold';
      session.bumpScopeGeneration();
      act(() => session.update({ me: next, scopeSeq: 1 }));
      expectSafe(nothingLeft(), 'Người mới không được thấy địa chỉ của lần trước');
      await release(held);
      await settle();
      expectSafe(
        !JSON.stringify(formProps.map((item) => item.draft)).includes(DRAFT) &&
          !pageShows('Đã lưu'),
        'Không lần dựng nào được có nháp hay thông báo của người trước',
      );
    });
  });

  it('10-11.S8c: đang sửa cấu hình, ghi chi nhánh xong mà GET chi tiết lỗi 500, thử lại, nháp vẫn còn', async () => {
    let failDetail = false;
    const { makeDirty, writes } = await setup({
      handler: ({ method, path }) => {
        if (method === 'PUT' && path === BRANCH.putPath) failDetail = true;
        if (method === 'GET' && path === '/customers/20' && failDetail) {
          throw apiError(500, 'INTERNAL_ERROR');
        }
        return NOT_HANDLED;
      },
    });
    makeDirty();
    const input = box(FIRST);
    await clickReady(BRANCH.openButton);
    type('Địa chỉ', 'Số 99 Đường Mẫu');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Chi nhánh phải lưu được');
    await waitForSafe(() => pageShows('Máy chủ gặp sự cố'), 'Phải có dải lỗi của chi tiết');
    expect(box(FIRST) === input).toBe(true);
    expectSafe(firstIs(DRAFT), 'Nháp cấu hình phải còn');
    failDetail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await waitForSafe(() => !pageShows('Máy chủ gặp sự cố'), 'Thử lại được thì hết dải lỗi');
    expectSafe(firstIs(DRAFT) && !configButton(SAVE).disabled, 'Vẫn lưu được nháp');
    expect(writes().length).toBe(1);
  });

  it('10-11.S8d: ghi chi nhánh xong, GET cấu hình lỗi 500 thì chỉ khối cấu hình có dải lỗi, nháp còn', async () => {
    const { state, handler } = control();
    const { makeDirty } = await setup({
      handler: (request, serve) => {
        if (request.method === 'PUT' && request.path === BRANCH.putPath) {
          state.get = apiError(500, 'INTERNAL_ERROR');
        }
        return handler(request, serve);
      },
    });
    makeDirty();
    await clickReady(BRANCH.openButton);
    type('Địa chỉ', 'Số 99 Đường Mẫu');
    fireEvent.click(saveButton());
    await waitForSafe(() => blockShows('Máy chủ gặp sự cố'), 'Khối cấu hình phải có dải lỗi');
    expectSafe(firstIs(DRAFT), 'Nháp phải còn');
    expect(screen.getAllByRole('button', { name: 'Tải lại' }).length).toBe(1);
    state.get = 'serve';
    press('Tải lại');
    await waitForSafe(() => !blockShows('Máy chủ gặp sự cố'), 'Tải lại được thì hết dải lỗi');
    expectSafe(firstIs(DRAFT), 'Nháp vẫn phải còn');
  });

  it('10-14.21: sửa tiếp sau khi lưu thì hết thông báo đã lưu', async () => {
    const { makeDirty } = await setup({ configs: { 20: DEFAULT_CONFIG } });
    press(SAVE);
    await waitForSafe(
      () => blockShows(SAVED_TEXT) && !configButton('Thêm địa chỉ nhận').disabled,
      'Phải lưu xong',
    );
    press('Thêm địa chỉ nhận');
    makeDirty();
    expectSafe(!blockShows('Đã lưu'), 'Nháp chưa lưu không được đi cùng câu đã lưu');
  });
});
