import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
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

/** Đếm lời gọi hook ghi của màn. `late` khác `null` thì trả kết quả đó thay cho lõi ghi. */
const hook = vi.hoisted(() => ({
  update: vi.fn<(kind: string) => void>(),
  late: null as Promise<unknown> | null,
}));

vi.mock('../../queries/customers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../queries/customers')>();
  const wrap =
    <P, R>(kind: string, send: (params: P) => Promise<R>) =>
    (params: P): Promise<R> => {
      hook.update(kind);
      return hook.late === null ? send(params) : (hook.late as Promise<R>);
    };
  return {
    ...actual,
    useCustomerMutations: () => {
      const handle = actual.useCustomerMutations();
      return { ...handle, update: wrap('customer', handle.update) };
    },
    useBranchMutations: (customerId: number) => {
      const handle = actual.useBranchMutations(customerId);
      return { ...handle, update: wrap('branch', handle.update) };
    },
    useContactMutations: (customerId: number) => {
      const handle = actual.useContactMutations(customerId);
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
            !pageShows(CONFLICT),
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
      await waitForSafe(
        () => pageShows('Đã lưu "Tên Mới".'),
        'Tải lại được thì chỉ còn báo đã lưu',
      );
      expect(hook.update.mock.calls.length).toBe(1);
      expect([gets(kind.getPath).length, writes().length]).toEqual([before + 1, 1]);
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
});
