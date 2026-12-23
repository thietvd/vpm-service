import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  blockShows,
  box,
  CONFIG_PATH,
  configButton,
  DRAFT,
  enabled,
  FIRST,
  firstIs,
  isFormShown,
  LOCKED,
  OTHER,
  press,
  SAVE,
  setupConfig,
  typeIn,
  withFirst,
} from '../../../test/helpers/customer-config';
import {
  advanceClock,
  apiError,
  clickReady,
  dialog,
  EDIT_KINDS,
  field,
  mockCustomerApi,
  noDialog,
  NOT_HANDLED,
  pageButton,
  pageShows,
  renderCustomers,
  saveButton,
  setupCustomerTests,
  type,
  type EditKind,
  settle,
} from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import type { ScopedWriteResult } from '../../queries/scoped-write';

type LateResult = ScopedWriteResult<never>;

/**
 * Đếm lời gọi hook ghi của màn. `late` khác `null` thì trả kết quả đó thay cho lõi ghi. `frozenScope`
 * khác `null` thì màn vẫn thấy thế hệ đó ở mọi lần dựng, còn `getScopeGeneration` đọc thế hệ thật.
 */
const hook = vi.hoisted(() => ({
  update: vi.fn<(kind: string) => void>(),
  late: null as Promise<unknown> | null,
  frozenScope: null as number | null,
}));

vi.mock('../../queries/customers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../queries/customers')>();
  const wrap =
    <P, R>(kind: string, send: (params: P) => Promise<R>) =>
    (params: P): Promise<R> => {
      hook.update(kind);
      return hook.late === null ? send(params) : (hook.late as Promise<R>);
    };
  const frozen = <T extends { scopeGenAtRender: number }>(handle: T): T => ({
    ...handle,
    scopeGenAtRender: hook.frozenScope ?? handle.scopeGenAtRender,
  });
  return {
    ...actual,
    useCustomerMutations: () => {
      const handle = frozen(actual.useCustomerMutations());
      return { ...handle, update: wrap('customer', handle.update) };
    },
    useBranchMutations: (customerId: number) => {
      const handle = frozen(actual.useBranchMutations(customerId));
      return { ...handle, update: wrap('branch', handle.update) };
    },
    useContactMutations: (customerId: number) => {
      const handle = frozen(actual.useContactMutations(customerId));
      return { ...handle, update: wrap('contact', handle.update) };
    },
  };
});

const CONFLICT = 'Dữ liệu này vừa được thay đổi ở nơi khác, nên chưa lưu.';
const loadLatestButton = () =>
  within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Tải bản mới' });
const updateCalls = (kind: EditKind) =>
  hook.update.mock.calls.filter(([called]) => called === kind.kind).length;

const [INFO, BRANCH, CONTACT] = EDIT_KINDS;

describe('10-11, tầng màn với hook ghi', () => {
  setupCustomerTests();
  beforeEach(() => {
    hook.update.mockClear();
    hook.late = null;
    hook.frozenScope = null;
  });

  async function openDetail(kind: EditKind, options?: Parameters<typeof mockCustomerApi>[0]) {
    const api = mockCustomerApi(options);
    const view = renderCustomers('/khach-hang/20');
    await screen.findByTestId('branch-row-31');
    await clickReady(kind.openButton);
    return { ...api, ...view };
  }

  describe.each(EDIT_KINDS)('khối $label', (kind) => {
    it.each([
      [
        'thành công',
        { status: 'succeeded', data: { id: 1, name: 'Tên Muộn' }, writeCompletedAt: 1 },
      ],
      ['lỗi', { status: 'error', error: apiError(500, 'INTERNAL_ERROR') }],
      ['409', { status: 'error', error: apiError(409, 'STALE_VERSION', { current_version: 2 }) }],
    ] as const)(
      '10-11.S4h: hook trả kết quả %s sau khi đổi thế hệ thì màn bỏ kết quả, không làm mới khóa của thế hệ mới',
      async (_label, result) => {
        const { session, queryClient, gets } = await openDetail(kind);
        // Màn chưa kịp thấy thế hệ mới, nên chỉ còn phép so sau `await` chặn được kết quả.
        hook.frozenScope = session.getScopeGeneration();
        const late = createDeferred<LateResult>();
        hook.late = late.promise;
        type(kind.nameField, 'Tên Mới');
        fireEvent.click(saveButton());
        await settle();
        expect(updateCalls(kind)).toBe(1);

        // Chỉ thế hệ đổi: không dựng lại màn, nên lượt mở và id của hộp vẫn như lúc gửi.
        session.bumpScopeGeneration();
        const before = gets(kind.getPath).length;
        await act(async () => {
          late.resolve(result as LateResult);
          await Promise.resolve();
        });
        await settle();
        expectSafe(
          queryClient.getQueryState(kind.queryKey)?.isInvalidated === false &&
            gets(kind.getPath).length === before,
          'Kết quả của phiên cũ không được làm mới dữ liệu của phiên mới',
        );
        expectSafe(
          !pageShows('Đã lưu') &&
            !pageShows('Tên Muộn') &&
            !pageShows('Máy chủ gặp sự cố') &&
            !pageShows(CONFLICT) &&
            field(kind.nameField).value === 'Tên Mới',
          'Kết quả của phiên cũ không được hiện',
        );
      },
    );

    it('10-11.S5b: PUT xong mà GET lỗi thì nói rõ đã lưu, Tải lại chỉ thêm một GET, không gọi lại hook ghi', async () => {
      let fail = false;
      const { gets, writes } = await openDetail(kind, {
        handler: ({ method, path }) => {
          if (method === 'PUT') fail = true;
          if (method === 'GET' && path === kind.getPath && fail) {
            throw apiError(500, 'INTERNAL_ERROR');
          }
          return NOT_HANDLED;
        },
      });
      type(kind.nameField, 'Tên Mới');
      fireEvent.click(saveButton());
      await waitForSafe(
        () => pageShows('Đã lưu "Tên Mới", nhưng chưa tải lại được dữ liệu.'),
        'Phải nói rõ đã lưu nhưng chưa tải lại được',
      );
      fail = false;
      const before = gets(kind.getPath).length;
      fireEvent.click(pageButton('Tải lại'));
      await settle();
      expect([
        hook.update.mock.calls.length,
        gets(kind.getPath).length - before,
        writes().length,
      ]).toEqual([1, 1, 1]);
      await waitForSafe(
        () => pageShows('Đã lưu "Tên Mới".'),
        'Tải lại được thì chỉ còn báo đã lưu',
      );
    });
  });

  /**
   * Khối kia đang ghi thì khối này nhận 409. Ghi xong, khối kia hủy GET sau 409 rồi phát GET khác.
   * Mỗi GET của khối này có cổng riêng.
   */
  async function conflictDuringOtherWrite(kind: EditKind, other: EditKind) {
    const otherPut = createDeferred<void>();
    const gates: ReturnType<typeof createDeferred<unknown>>[] = [];
    let gated = false;
    const view = await openDetail(other, {
      handler: ({ method, path }, serve) => {
        if (method === 'PUT' && path === other.putPath) return otherPut.promise.then(serve);
        // Chỉ giữ các GET sau lần lưu đầu. Lần lưu lại thì để máy chủ giả trả lời.
        if (method === 'PUT' && path === kind.putPath) gated = gates.length === 0;
        if (method !== 'GET' || path !== kind.getPath || !gated) return NOT_HANDLED;
        const gate = createDeferred<unknown>();
        gates.push(gate);
        return gate.promise;
      },
    });
    const read = () =>
      ({
        customer: () => view.customers.get(20),
        branch: () => [view.branches.get(31)],
        contact: () => ({ items: [view.contacts.get(51)], total: 1 }),
      })[kind.kind]();
    const oldData = read();
    type(other.otherField, 'Giá trị khối kia');
    fireEvent.click(saveButton());
    await waitForSafe(() => view.writes().length === 1, 'Khối kia phải đang ghi');
    // Rời màn rồi quay lại, để hộp của khối kia không còn che mà lệnh ghi vẫn đang chờ.
    act(() => view.router().navigate('/no-access'));
    await waitForSafe(noDialog, 'Phải rời màn');
    act(() => view.router().navigate('/khach-hang/20'));
    await screen.findByTestId('branch-row-31');

    await clickReady(kind.openButton);
    type(kind.nameField, 'Tên Nháp');
    view.editElsewhere(kind.kind, kind.id, { [kind.otherKey]: 'Địa chỉ người khác' });
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows(CONFLICT) && gates.length === 1, 'Phải đọc lại sau 409');

    await act(async () => {
      otherPut.resolve();
      await Promise.resolve();
    });
    await waitForSafe(() => gates.length === 2, 'GET bị hủy thì phải có GET thay thế');
    expect(loadLatestButton().disabled).toBe(true);
    // Phản hồi của GET đã hủy về muộn, mang bản cũ.
    await act(async () => {
      advanceClock();
      gates[0]!.resolve(oldData);
      await Promise.resolve();
    });
    await settle();
    expectSafe(
      loadLatestButton().disabled && field(kind.nameField).value === 'Tên Nháp',
      'Bản cũ về muộn không được mở nút Tải bản mới',
    );
    const putsOf = () => view.writes().filter((item) => item.path === kind.putPath).length;
    expect(putsOf()).toBe(1);
    const serveNew = (gate: (typeof gates)[number]) =>
      act(async () => {
        advanceClock();
        gate.resolve(read());
        await Promise.resolve();
      });
    /** Lấy bản mới, sửa, lưu: khóa của khối không bị kẹt. */
    const loadAndSave = async () => {
      await waitForSafe(() => !loadLatestButton().disabled, 'GET thay thế về thì phải mở nút');
      fireEvent.click(loadLatestButton());
      expectSafe(
        field(kind.otherField).value === 'Địa chỉ người khác' && putsOf() === 1,
        'Hộp phải theo bản mới và chưa gửi thêm lệnh',
      );
      type(kind.nameField, 'Tên Sửa Lại');
      fireEvent.click(saveButton());
      await waitForSafe(noDialog, 'Phải lưu được');
      const last = view.writes().at(-1)!.body;
      expectSafe(
        putsOf() === 2 && last['base_version'] === 2 && last['name'] === 'Tên Sửa Lại',
        'PUT thứ hai phải theo bản mới',
      );
      const button = kind.blockButton;
      await waitForSafe(() => !pageButton(button).disabled, 'Khóa của khối phải mở lại');
    };
    return { ...view, gates, serveNew, loadAndSave, putsOf };
  }

  describe.each([
    { kind: INFO, other: BRANCH },
    { kind: BRANCH, other: INFO },
    { kind: CONTACT, other: BRANCH },
  ])('khối $kind.label nhận 409 khi khối $other.label đang ghi', ({ kind, other }) => {
    it('10-11.S3e: GET sau 409 bị hủy, GET thay thế về thì mới tải được bản mới và lưu lại', async () => {
      const { gates, serveNew, loadAndSave } = await conflictDuringOtherWrite(kind, other);
      await serveNew(gates[1]!);
      await loadAndSave();
      expect(gates.length).toBe(2);
    });

    it('10-11.S3f: GET thay thế lỗi thì có Tải lại chỉ gọi GET, tải được thì lưu lại', async () => {
      const { gates, serveNew, loadAndSave, putsOf } = await conflictDuringOtherWrite(kind, other);
      await act(async () => {
        gates[1]!.reject(apiError(500, 'INTERNAL_ERROR'));
        await Promise.resolve();
      });
      const reload = await within(dialog()).findByRole('button', { name: 'Tải lại' });
      expect(saveButton().disabled).toBe(true);
      fireEvent.click(reload);
      await waitForSafe(() => gates.length === 3, 'Tải lại phải gửi một GET');
      expect([loadLatestButton().disabled, putsOf()]).toEqual([true, 1]);
      await serveNew(gates[2]!);
      await loadAndSave();
    });
  });

  /** Như trên, cho khối cấu hình: nháp nằm ngoài hộp nên có vòng đời riêng. */
  async function configConflictDuringOtherWrite() {
    const branchPut = createDeferred<void>();
    const gates: ReturnType<typeof createDeferred<unknown>>[] = [];
    let gated = false;
    const view = await setupConfig({
      handler: ({ method, path }, serve) => {
        if (method === 'PUT' && path === BRANCH.putPath) return branchPut.promise.then(serve);
        if (method === 'PUT' && path === CONFIG_PATH) gated = gates.length === 0;
        if (method !== 'GET' || path !== CONFIG_PATH || !gated) return NOT_HANDLED;
        const gate = createDeferred<unknown>();
        gates.push(gate);
        return gate.promise;
      },
    });
    const oldConfig = view.configs.get(20);
    await clickReady(BRANCH.openButton);
    type(BRANCH.otherField, 'Giá trị khối kia');
    fireEvent.click(saveButton());
    await waitForSafe(() => view.writes().length === 1, 'Chi nhánh phải đang ghi');
    // Rời màn rồi quay lại, để hộp chi nhánh không còn che mà lệnh ghi vẫn đang chờ.
    act(() => view.router().navigate('/no-access'));
    await waitForSafe(noDialog, 'Phải rời màn');
    act(() => view.router().navigate('/khach-hang/20'));
    await waitForSafe(
      () =>
        screen.queryByTestId('customer-config') !== null && isFormShown() && !box(FIRST).disabled,
      'Khối cấu hình phải dựng lại',
    );
    await settle();

    view.makeDirty();
    view.editConfigElsewhere(20, withFirst(OTHER));
    press(SAVE);
    await waitForSafe(() => blockShows(CONFLICT) && gates.length === 1, 'Phải đọc lại sau 409');
    await act(async () => {
      branchPut.resolve();
      await Promise.resolve();
    });
    await waitForSafe(() => gates.length === 2, 'GET bị hủy thì phải có GET thay thế');
    // Phản hồi của GET đã hủy về muộn, mang bản cũ.
    await act(async () => {
      advanceClock();
      gates[0]!.resolve(oldConfig);
      await Promise.resolve();
    });
    await settle();
    const putsOf = () => view.writes().filter((item) => item.path === CONFIG_PATH);
    expect([configButton('Tải bản mới').disabled, enabled(), putsOf().length]).toEqual([
      true,
      LOCKED,
      1,
    ]);
    expectSafe(firstIs(DRAFT), 'Nháp phải còn nguyên');

    const loadAndSave = async (gate: (typeof gates)[number]) => {
      await act(async () => {
        advanceClock();
        gate.resolve(view.configs.get(20));
        await Promise.resolve();
      });
      await waitForSafe(() => !configButton('Tải bản mới').disabled, 'GET thay thế về thì mở nút');
      expectSafe(firstIs(DRAFT), 'Chưa bấm thì chưa thay nháp');
      press('Tải bản mới');
      expectSafe(firstIs(OTHER) && !blockShows(CONFLICT), 'Khối phải theo bản mới');
      typeIn(FIRST, 'sua.lai@example.com');
      press(SAVE);
      await waitForSafe(() => blockShows('Đã lưu "Cấu hình khách hàng".'), 'Phải lưu được');
      expect(putsOf().map(({ body }) => body['base_version'])).toEqual([1, 2]);
      await waitForSafe(() => !box(FIRST).disabled, 'Khóa của khối phải mở lại');
      expectSafe(firstIs('sua.lai@example.com'), 'Phải theo bản vừa lưu');
    };
    return { ...view, gates, loadAndSave, putsOf };
  }

  it('10-11.S3h: cấu hình nhận 409 khi chi nhánh đang ghi, GET thay thế về thì mới tải được bản mới và lưu lại', async () => {
    const { gates, loadAndSave } = await configConflictDuringOtherWrite();
    await loadAndSave(gates[1]!);
    expect(gates.length).toBe(2);
  });

  it('10-11.S3i: cấu hình nhận 409 khi chi nhánh đang ghi, GET thay thế lỗi thì Tải lại chỉ gọi GET, tải được thì lưu lại', async () => {
    const { gates, loadAndSave, putsOf } = await configConflictDuringOtherWrite();
    await act(async () => {
      gates[1]!.reject(apiError(500, 'INTERNAL_ERROR'));
      await Promise.resolve();
    });
    await waitForSafe(() => blockShows('Chưa tải được bản mới.'), 'Phải báo chưa tải được');
    expectSafe(firstIs(DRAFT), 'Nháp phải còn nguyên');
    press('Tải lại');
    await waitForSafe(() => gates.length === 3, 'Tải lại phải gửi một GET');
    expect([configButton('Tải bản mới').disabled, putsOf().length]).toEqual([true, 1]);
    await loadAndSave(gates[2]!);
  });
});
