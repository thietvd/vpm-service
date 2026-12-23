import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  apiError,
  clickReady,
  dialog,
  EDIT_KINDS,
  field,
  hasButton,
  mockCustomerApi,
  noDialog,
  NOT_HANDLED,
  pageButton,
  pageShows,
  refetchInBackground,
  renderCustomers,
  saveButton,
  setupCustomerTests,
  type,
  type EditKind,
} from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import { waitForSafe } from '../../../test/helpers/safe-dom';

interface ModalProps {
  target: { openSeq: number };
  onClose: () => void;
  onLatestLoaded: () => void;
  onSubmit: (payload: never) => void;
}

/** Mọi props từng truyền cho hai hộp, để gọi lại callback của lần mở trước. */
const modalProps: ModalProps[] = [];
const lastModal = () => modalProps.at(-1)!;

vi.mock('./CustomerFormModal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./CustomerFormModal')>();
  return {
    ...actual,
    CustomerFormModal: function Wrapped(props: Parameters<typeof actual.CustomerFormModal>[0]) {
      modalProps.push(props);
      return <actual.CustomerFormModal {...props} />;
    },
  };
});

vi.mock('./BranchFormModal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./BranchFormModal')>();
  return {
    ...actual,
    BranchFormModal: function Wrapped(props: Parameters<typeof actual.BranchFormModal>[0]) {
      modalProps.push(props);
      return <actual.BranchFormModal {...props} />;
    },
  };
});

const writeCore = { busy: false };

vi.mock('../../queries/scoped-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../queries/scoped-write')>();
  return {
    ...actual,
    runScopedWrite: (...args: Parameters<typeof actual.runScopedWrite>) =>
      writeCore.busy ? Promise.resolve({ status: 'busy' }) : actual.runScopedWrite(...args),
  };
});

const LIST_KEY = ['customers', 'listCustomers', 5, { page: 1, page_size: 50 }] as const;
const CONFLICT = 'Dữ liệu này vừa được thay đổi ở nơi khác, nên chưa lưu.';
const RELOAD_FAILED = 'nhưng chưa tải lại được dữ liệu.';

const settle = () => act(async () => Promise.resolve());
const cancelButton = () => within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Hủy' });
const loadLatestButton = () =>
  within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Tải bản mới' });

async function openDetail(kind: EditKind, handler?: Parameters<typeof mockCustomerApi>[0]) {
  const api = mockCustomerApi(handler);
  const view = renderCustomers('/khach-hang/20');
  await screen.findByTestId('branch-row-31');
  await clickReady(kind.openButton);
  const openAgain = () => clickReady(kind.openButton);
  return { ...api, ...view, openAgain };
}

const isGet = (kind: EditKind, { method, path }: { method: string; path: string }) =>
  method === 'GET' && path === kind.getPath;
const isPut = (kind: EditKind, { method, path }: { method: string; path: string }) =>
  method === 'PUT' && path === kind.putPath;

/** Payload đúng schema của lần mở có `openSeq`, để chỉ còn điều kiện của màn chặn được nó. */
const payloadOf = (kind: EditKind, openSeq: number) => {
  const input =
    kind.kind === 'customer'
      ? { alias: null, register_address: 'Số 9', email: null, level: null, active: true }
      : { address: null, type: null, cit_company: null, latitude: null, longitude: null };
  return {
    kind: 'edit',
    openSeq,
    id: kind.id,
    input: { ...input, name: 'Tên Gửi Muộn', base_version: 1 },
  } as never;
};

describe.each(EDIT_KINDS)('10-11, khối $label', (kind) => {
  setupCustomerTests();
  beforeEach(() => {
    modalProps.length = 0;
  });

  it('10-11.S1a: GET nền mang bản mới khi đang sửa thì giữ nháp, Lưu gửi phiên bản và giá trị gốc', async () => {
    const { queryClient, editElsewhere, gets, writes } = await openDetail(kind);
    type(kind.nameField, 'Tên Nháp');
    editElsewhere(kind.kind, kind.id, { [kind.otherKey]: 'Địa chỉ người khác' });
    const before = gets(kind.getPath).length;
    act(() => refetchInBackground(queryClient, kind.queryKey));
    await waitForSafe(
      () => gets(kind.getPath).length === before + 1 && pageShows('Địa chỉ người khác'),
      'Trang phía sau phải có bản mới',
    );
    expectSafe(
      field(kind.nameField).value === 'Tên Nháp' && field(kind.otherField).value === kind.oldOther,
      'Hộp phải giữ nguyên nháp',
    );
    fireEvent.click(saveButton());
    await waitForSafe(() => writes().length === 1, 'Phải gửi một PUT');
    const { body } = writes()[0]!;
    expectSafe(
      body['base_version'] === 1 &&
        body[kind.nameKey] === 'Tên Nháp' &&
        body[kind.otherKey] === kind.oldOther,
      'PUT phải theo bản gốc lúc mở hộp',
    );
  });

  it('10-11.S1b: GET nền lỗi 500 khi đang sửa thì hộp và nháp còn, vẫn lưu được', async () => {
    let fail = false;
    const { queryClient, writes } = await openDetail(kind, {
      handler: (request) => {
        if (isGet(kind, request) && fail) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    type(kind.nameField, 'Tên Nháp');
    fail = true;
    act(() => refetchInBackground(queryClient, kind.queryKey));
    await screen.findByRole('button', { name: 'Thử lại', hidden: true });
    expectSafe(field(kind.nameField).value === 'Tên Nháp', 'Hộp và nháp phải còn');
    fail = false;
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Phải lưu được');
    expect([writes().length, writes()[0]?.body['base_version']]).toEqual([1, 1]);
  });

  it('10-11.S1c: mở hộp khi nguồn đang tải nền thì không gửi thêm GET và dùng ngay bản đang hiện', async () => {
    const held = createDeferred<void>();
    let hold = false;
    const api = mockCustomerApi({
      handler: (request, serve) =>
        isGet(kind, request) && hold ? held.promise.then(serve) : NOT_HANDLED,
    });
    const { queryClient } = renderCustomers('/khach-hang/20');
    await screen.findByTestId('branch-row-31');
    hold = true;
    act(() => refetchInBackground(queryClient, kind.queryKey));
    await settle();
    const before = api.gets(kind.getPath).length;
    await clickReady(kind.openButton);
    expectSafe(field(kind.nameField).value === kind.oldName, 'Hộp phải có ngay dữ liệu đang hiện');
    await settle();
    expect(api.gets(kind.getPath).length).toBe(before);
  });

  /** Người khác sửa sau khi mở hộp, rồi bấm Lưu và nhận 409. GET sau đó do `held` giữ. */
  async function conflict(mode: 'held' | 'failed') {
    const held = createDeferred<void>();
    const state = { conflicted: false, fail: mode === 'failed' };
    const view = await openDetail(kind, {
      handler: (request, serve) => {
        if (isPut(kind, request)) {
          state.conflicted = true;
        } else if (isGet(kind, request) && state.conflicted) {
          if (state.fail) throw apiError(500, 'INTERNAL_ERROR');
          if (mode === 'held') return held.promise.then(serve);
        }
        return NOT_HANDLED;
      },
    });
    type(kind.nameField, 'Tên Nháp');
    view.editElsewhere(kind.kind, kind.id, { [kind.otherKey]: 'Địa chỉ người khác' });
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows(CONFLICT), 'Phải có câu báo xung đột');
    return { ...view, held, state };
  }

  it('10-11.S3a: 409 thì đúng một PUT, giữ nháp, khóa Lưu, chưa cho lấy bản cũ', async () => {
    const { writes } = await conflict('held');
    expect(writes().length).toBe(1);
    expectSafe(field(kind.nameField).value === 'Tên Nháp', 'Phải giữ nháp');
    expect([saveButton().disabled, loadLatestButton().disabled]).toEqual([true, true]);
  });

  it('10-11.S3b: tải bản mới rồi sửa một ô thì lưu được với phiên bản mới', async () => {
    const { writes, held } = await conflict('held');
    held.resolve();
    await waitForSafe(() => !loadLatestButton().disabled, 'GET về thì phải cho tải bản mới');
    expectSafe(field(kind.nameField).value === 'Tên Nháp', 'Chưa bấm thì chưa thay nháp');
    fireEvent.click(loadLatestButton());
    expectSafe(
      field(kind.nameField).value === kind.oldName &&
        field(kind.otherField).value === 'Địa chỉ người khác' &&
        !pageShows(CONFLICT),
      'Hộp phải theo bản mới và hết xung đột',
    );
    type(kind.nameField, 'Tên Sửa Lại');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Phải lưu được');
    const body = writes()[1]!.body;
    expectSafe(
      writes().length === 2 &&
        body['base_version'] === 2 &&
        body[kind.nameKey] === 'Tên Sửa Lại' &&
        body[kind.otherKey] === 'Địa chỉ người khác',
      'PUT thứ hai phải theo bản mới',
    );
  });

  it('10-11.S3c: GET sau 409 lỗi thì vẫn khóa Lưu, giữ nháp, tải lại được', async () => {
    const { state, gets, writes } = await conflict('failed');
    const reload = await within(dialog()).findByRole('button', { name: 'Tải lại' });
    expectSafe(
      saveButton().disabled && field(kind.nameField).value === 'Tên Nháp',
      'Chưa có bản mới thì vẫn khóa Lưu và giữ nháp',
    );
    state.fail = false;
    const before = gets(kind.getPath).length;
    fireEvent.click(reload);
    await waitForSafe(
      () => within(dialog()).queryByRole('button', { name: 'Tải bản mới' }) !== null,
      'Tải lại được thì phải có bản mới',
    );
    expect([gets(kind.getPath).length, writes().length]).toEqual([before + 1, 1]);
  });

  it('10-11.S4a: gửi hai lần liền thì chỉ một lệnh ghi, hộp vẫn khóa đến khi ghi xong', async () => {
    const put = createDeferred<void>();
    const { writes } = await openDetail(kind, {
      handler: (request, serve) => (isPut(kind, request) ? put.promise.then(serve) : NOT_HANDLED),
    });
    type(kind.nameField, 'Tên Mới');
    const form = dialog().querySelector('form')!;
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    await settle();
    expect(writes().length).toBe(1);
    expect(cancelButton().disabled).toBe(true);
  });

  it('10-11.S4b: đang ghi thì không đóng được hộp', async () => {
    const put = createDeferred<void>();
    const { writes } = await openDetail(kind, {
      handler: (request, serve) => (isPut(kind, request) ? put.promise.then(serve) : NOT_HANDLED),
    });
    type(kind.nameField, 'Tên Mới');
    fireEvent.click(saveButton());
    await waitForSafe(() => writes().length === 1, 'Phải đang ghi');
    act(() => lastModal().onClose());
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Hủy' }).disabled).toBe(
      true,
    );
    expect(noDialog()).toBe(false);
  });

  it('10-11.S4c: rời màn khi đang ghi thì vẫn làm mới, quay lại thấy bản mới và không có thông báo', async () => {
    const put = createDeferred<void>();
    const { router, writes, gets } = await openDetail(kind, {
      handler: (request, serve) => (isPut(kind, request) ? put.promise.then(serve) : NOT_HANDLED),
    });
    type(kind.nameField, 'Tên Mới');
    fireEvent.click(saveButton());
    await waitForSafe(() => writes().length === 1, 'Phải đang ghi');
    act(() => router().navigate('/khach-hang'));
    await screen.findByTestId('customer-row-21');
    const before = gets('/customers').length;
    await act(async () => {
      put.resolve();
      await Promise.resolve();
    });
    await waitForSafe(() => gets('/customers').length === before + 1, 'Ghi xong phải làm mới');
    act(() => router().navigate('/khach-hang/20'));
    await waitForSafe(
      () => pageShows('Tên Mới') && !pageButton('Thêm chi nhánh').disabled,
      'Quay lại phải thấy bản mới',
    );
    expectSafe(!pageShows('Đã lưu') && noDialog(), 'Lần gửi trước không được để lại thông báo');
  });

  it('10-11.S4d: onSubmit của lần mở trước không gửi lệnh nào', async () => {
    const { openAgain, writes } = await openDetail(kind);
    const stale = lastModal();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy' }));
    await waitForSafe(noDialog, 'Phải đóng hộp');
    await openAgain();
    act(() => stale.onSubmit(payloadOf(kind, stale.target.openSeq)));
    await settle();
    expect(writes().length).toBe(0);
  });

  it('10-11.S4e: onClose của lần mở trước không đóng hộp đang mở', async () => {
    const { openAgain } = await openDetail(kind);
    const stale = lastModal();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy' }));
    await waitForSafe(noDialog, 'Phải đóng hộp');
    await openAgain();
    act(() => stale.onClose());
    await settle();
    expect(noDialog()).toBe(false);
  });

  it('10-11.S4f: "Tải bản mới" của lần mở trước không gỡ xung đột của lần này', async () => {
    const { openAgain, editElsewhere, queryClient } = await openDetail(kind);
    const stale = lastModal();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy' }));
    await waitForSafe(noDialog, 'Phải đóng hộp');
    await openAgain();
    editElsewhere(kind.kind, kind.id, { [kind.otherKey]: 'Địa chỉ người khác' });
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows(CONFLICT), 'Phải có câu báo xung đột');
    act(() => stale.onLatestLoaded());
    await settle();
    expectSafe(
      pageShows(CONFLICT) && saveButton().disabled && queryClient.isMutating() === 0,
      'Xung đột của lần này phải còn',
    );
  });

  it('10-11.S4g: cache nguồn vừa bị xóa mà hộp chưa kịp đóng thì bấm Lưu không gửi lệnh', async () => {
    const { queryClient, writes } = await openDetail(kind);
    const { onSubmit, target } = lastModal();
    act(() => {
      queryClient.removeQueries({ queryKey: kind.queryKey, exact: true });
      onSubmit(payloadOf(kind, target.openSeq));
    });
    await settle();
    expect(writes().length).toBe(0);
  });

  it.each([
    ['thành công', null],
    ['lỗi', apiError(500, 'INTERNAL_ERROR')],
  ] as const)(
    '10-11.S4h [Hồi quy]: đổi thế hệ phiên khi PUT đang chờ thì bỏ kết quả %s',
    async (_label, error) => {
      const put = createDeferred<void>();
      const { session, writes } = await openDetail(kind, {
        handler: (request, serve) => (isPut(kind, request) ? put.promise.then(serve) : NOT_HANDLED),
      });
      type(kind.nameField, 'Tên Mới');
      fireEvent.click(saveButton());
      await waitForSafe(() => writes().length === 1, 'Phải đang ghi');
      session.bumpScopeGeneration();
      await act(async () => {
        if (error === null) put.resolve();
        else put.reject(error);
        await Promise.resolve();
      });
      await settle();
      expectSafe(
        !pageShows('Đã lưu') && !pageShows('Máy chủ gặp sự cố'),
        'Kết quả của phiên cũ không được hiện',
      );
    },
  );

  it('10-11.S5a: bản tải về cùng mốc với lần ghi thì chưa mở khóa, mới hơn mới mở', async () => {
    let sameTime = false;
    const { writes } = await openDetail(kind, {
      handler: (request, serve) => {
        if (isPut(kind, request)) sameTime = true;
        // Mọi GET đều giữ nguyên giờ, vì một GET khác tăng giờ là đủ làm lệch mốc.
        return request.method === 'GET' && sameTime ? serve() : NOT_HANDLED;
      },
    });
    type(kind.nameField, 'Tên Mới');
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows(RELOAD_FAILED), 'Cùng mốc thì phải báo chưa tải lại được');
    expect(pageButton('Tải lại').disabled).toBe(false);
    const button = kind.kind === 'customer' ? kind.openButton : 'Thêm chi nhánh';
    expect(pageButton(button).disabled).toBe(true);
    sameTime = false;
    fireEvent.click(pageButton('Tải lại'));
    await waitForSafe(
      () => !pageButton(button).disabled && !pageShows(RELOAD_FAILED),
      'Bản mới hơn mốc ghi thì phải mở khóa',
    );
    expect(writes().length).toBe(1);
  });

  it('10-11.S4k: lõi ghi trả busy thì giữ hộp và nháp, không báo đã lưu, bấm lại được', async () => {
    const { writes } = await openDetail(kind);
    type(kind.nameField, 'Tên Nháp');
    writeCore.busy = true;
    fireEvent.click(saveButton());
    await settle();
    writeCore.busy = false;
    expectSafe(
      field(kind.nameField).value === 'Tên Nháp' && !pageShows('Đã lưu'),
      'Phải giữ nháp và không báo đã lưu',
    );
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Bấm lại phải lưu được');
    expect(writes().length).toBe(1);
  });

  it('10-11.S5b: PUT xong mà GET lỗi thì nói rõ đã lưu, Tải lại chỉ thêm một GET', async () => {
    let fail = false;
    const { gets, writes } = await openDetail(kind, {
      handler: (request) => {
        if (isPut(kind, request)) fail = true;
        if (isGet(kind, request) && fail) throw apiError(500, 'INTERNAL_ERROR');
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
    await waitForSafe(() => pageShows('Đã lưu "Tên Mới".'), 'Tải lại được thì chỉ còn báo đã lưu');
    expect([gets(kind.getPath).length, writes().length]).toEqual([before + 1, 1]);
  });

  it('10-11.S5c: rời màn khi còn chờ tải lại, quay lại mà GET vẫn lỗi thì còn báo, tải được thì mở khóa', async () => {
    let fail = false;
    const { router, writes } = await openDetail(kind, {
      handler: (request) => {
        if (isPut(kind, request)) fail = true;
        if (isGet(kind, request) && fail) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    type(kind.otherField, 'Giá trị mới');
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows(RELOAD_FAILED), 'Phải đang chờ tải lại');
    act(() => router().navigate('/no-access'));
    await waitForSafe(() => !pageShows(RELOAD_FAILED), 'Phải rời màn');
    act(() => router().navigate('/khach-hang/20'));
    await waitForSafe(
      () => pageShows('Đã lưu, nhưng chưa tải lại được dữ liệu.'),
      'Quay lại vẫn phải báo chưa tải lại được',
    );
    fail = false;
    fireEvent.click(pageButton('Tải lại'));
    const button = kind.kind === 'customer' ? kind.openButton : 'Thêm chi nhánh';
    await waitForSafe(() => !pageButton(button).disabled, 'Tải lại được thì phải mở khóa');
    expect(writes().length).toBe(1);
  });

  describe.each([403, 404] as const)('nguồn trả %i', (status) => {
    const deniedError = () => apiError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND');

    it(`10-11.S6a (${status}): đang sửa mà nguồn bị từ chối thì xóa cache, đóng hộp, hết tên cũ, chờ bấm thử lại`, async () => {
      let denied = false;
      const { queryClient, gets } = await openDetail(kind, {
        handler: (request) => {
          if (isGet(kind, request) && denied) throw deniedError();
          return NOT_HANDLED;
        },
      });
      type(kind.nameField, 'Tên Nháp');
      denied = true;
      act(() => refetchInBackground(queryClient, kind.queryKey));
      await waitForSafe(noDialog, 'Hộp phải đóng');
      expectSafe(
        queryClient.getQueryData(kind.queryKey) === undefined &&
          !pageShows(kind.oldName) &&
          !pageShows('Tên Nháp'),
        'Cache, tên cũ và nháp phải mất',
      );
      const count = gets(kind.getPath).length;
      await settle();
      expect(gets(kind.getPath).length).toBe(count);
      denied = false;
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await waitForSafe(() => pageShows(kind.oldName), 'Thử lại được thì hiện lại');
      expect(gets(kind.getPath).length).toBe(count + 1);
      expect(noDialog()).toBe(true);
    });

    /** Sau khi bị từ chối, bấm thử lại mà GET còn chờ rồi trả 500: tên vừa lưu không được hiện. */
    async function expectNameGone(retryGate: ReturnType<typeof createDeferred<void>>) {
      expectSafe(!pageShows('Tên Vừa Lưu'), 'Bị từ chối thì tên vừa lưu phải mất');
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await settle();
      expectSafe(!pageShows('Tên Vừa Lưu'), 'GET thử lại còn chờ thì tên không được hiện lại');
      await act(async () => {
        retryGate.reject(apiError(500, 'INTERNAL_ERROR'));
        await Promise.resolve();
      });
      await screen.findByRole('button', { name: 'Thử lại' });
      expectSafe(!pageShows('Tên Vừa Lưu'), 'GET thử lại lỗi 500 thì tên không được hiện lại');
    }

    it(`10-11.S6b (${status}): nguồn bị từ chối sau khi đã báo đã lưu thì xóa hẳn tên vừa lưu`, async () => {
      const retryGate = createDeferred<void>();
      let step: 'ok' | 'denied' | 'retry' = 'ok';
      const { queryClient } = await openDetail(kind, {
        handler: (request) => {
          if (!isGet(kind, request) || step === 'ok') return NOT_HANDLED;
          if (step === 'retry') return retryGate.promise;
          step = 'retry';
          throw deniedError();
        },
      });
      type(kind.nameField, 'Tên Vừa Lưu');
      fireEvent.click(saveButton());
      await waitForSafe(() => pageShows('Đã lưu "Tên Vừa Lưu".'), 'Phải báo đã lưu');
      step = 'denied';
      act(() => refetchInBackground(queryClient, kind.queryKey));
      await screen.findByRole('button', { name: 'Thử lại' });
      await expectNameGone(retryGate);
    });

    it(`10-11.S6c (${status}): GET bị từ chối về khi PUT còn chờ thì PUT xong cũng không báo tên`, async () => {
      const put = createDeferred<void>();
      const retryGate = createDeferred<void>();
      let step: 'ok' | 'denied' | 'retry' = 'ok';
      const { queryClient, writes } = await openDetail(kind, {
        handler: (request, serve) => {
          if (isPut(kind, request)) return put.promise.then(serve);
          if (!isGet(kind, request) || step === 'ok') return NOT_HANDLED;
          if (step === 'retry') return retryGate.promise;
          step = 'retry';
          throw deniedError();
        },
      });
      type(kind.nameField, 'Tên Vừa Lưu');
      fireEvent.click(saveButton());
      await waitForSafe(() => writes().length === 1, 'Phải đang ghi');
      step = 'denied';
      act(() => refetchInBackground(queryClient, kind.queryKey));
      await waitForSafe(noDialog, 'Không chờ PUT, hộp phải đóng ngay');
      // Bấm thử lại trước khi PUT xong: lúc đó nguồn không còn ở trạng thái bị từ chối.
      fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));
      await act(async () => {
        put.resolve();
        await Promise.resolve();
      });
      await settle();
      expectSafe(!pageShows('Tên Vừa Lưu'), 'PUT xong muộn thì tên không được hiện');
      await act(async () => {
        retryGate.reject(apiError(500, 'INTERNAL_ERROR'));
        await Promise.resolve();
      });
      await screen.findByRole('button', { name: 'Thử lại' });
      expectSafe(!pageShows('Tên Vừa Lưu'), 'GET thử lại lỗi 500 thì tên không được hiện');
      expect(writes().length).toBe(1);
    });

    it(`10-11.S6d (${status}): GET ngay sau ghi bị từ chối thì không để lại tên vừa lưu`, async () => {
      const retryGate = createDeferred<void>();
      let step: 'ok' | 'denied' | 'retry' = 'ok';
      await openDetail(kind, {
        handler: (request) => {
          if (isPut(kind, request)) step = 'denied';
          if (!isGet(kind, request) || step === 'ok') return NOT_HANDLED;
          if (step === 'retry') return retryGate.promise;
          step = 'retry';
          throw deniedError();
        },
      });
      type(kind.nameField, 'Tên Vừa Lưu');
      fireEvent.click(saveButton());
      await waitForSafe(noDialog, 'Hộp phải đóng');
      await screen.findByRole('button', { name: 'Thử lại' });
      await expectNameGone(retryGate);
    });
  });
});

describe('10-11, riêng từng nguồn', () => {
  setupCustomerTests();
  beforeEach(() => {
    modalProps.length = 0;
  });

  it('10-11.S3d: chi nhánh không còn trong danh sách sau 409 thì báo không còn, chỉ có Đóng', async () => {
    const [, BRANCH] = EDIT_KINDS;
    const { branches, writes } = await openDetail(BRANCH, {
      handler: (request) => {
        if (request.method === 'PUT') {
          branches.delete(31);
          throw apiError(409, 'STALE_VERSION', { current_version: 2 });
        }
        return NOT_HANDLED;
      },
    });
    type(BRANCH.nameField, 'Tên Nháp');
    fireEvent.click(saveButton());
    await waitForSafe(
      () => pageShows('Bản ghi này không còn trong danh sách đang xem.'),
      'Phải báo bản ghi không còn',
    );
    expect(saveButton().disabled).toBe(true);
    expectSafe(
      within(dialog()).queryByRole('button', { name: 'Tải bản mới' }) === null &&
        within(dialog()).queryByRole('button', { name: 'Hủy' }) === null,
      'Chỉ được còn nút Đóng',
    );
    expect(writes().length).toBe(1);
  });

  describe.each([403, 404] as const)('getCustomer trả %i', (status) => {
    it(`10-11.S6e (${status}): ẩn mọi khối và đóng cả hộp chi nhánh đang mở`, async () => {
      const [INFO, BRANCH] = EDIT_KINDS;
      let denied = false;
      const { queryClient } = await openDetail(BRANCH, {
        handler: (request) => {
          if (isGet(INFO, request) && denied) {
            throw apiError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND');
          }
          return NOT_HANDLED;
        },
      });
      denied = true;
      act(() => refetchInBackground(queryClient, INFO.queryKey));
      await waitForSafe(noDialog, 'Hộp chi nhánh phải đóng');
      expectSafe(
        screen.queryByTestId('customer-branches') === null &&
          screen.queryByTestId('customer-info') === null,
        'Phải ẩn mọi khối',
      );
    });
  });

  describe('CU-01', () => {
    async function openCreate(handler?: Parameters<typeof mockCustomerApi>[0]) {
      const api = mockCustomerApi(handler);
      const view = renderCustomers();
      await screen.findByTestId('customer-row-20');
      await clickReady('Tạo khách hàng');
      type('Tên khách hàng', 'Tên Vừa Lưu');
      type('Địa chỉ đăng ký', 'Số 9 Đường Mẫu');
      return { ...api, ...view };
    }
    const isList = ({ method, path }: { method: string; path: string }) =>
      method === 'GET' && path === '/customers';

    it('10-11.S1d: danh sách tải nền lỗi 500 khi đang tạo thì giữ hộp và nháp, vẫn tạo được', async () => {
      let fail = false;
      const { queryClient, writes } = await openCreate({
        handler: (request) => {
          if (isList(request) && fail) throw apiError(500, 'INTERNAL_ERROR');
          return NOT_HANDLED;
        },
      });
      fail = true;
      act(() => refetchInBackground(queryClient, LIST_KEY));
      await screen.findByRole('button', { name: 'Thử lại', hidden: true });
      expectSafe(field('Tên khách hàng').value === 'Tên Vừa Lưu', 'Hộp và nháp phải còn');
      fail = false;
      fireEvent.click(saveButton());
      await waitForSafe(noDialog, 'Phải tạo được');
      expect(writes().length).toBe(1);
    });

    it('10-11.S4i: gửi hai lần liền thì chỉ một lệnh tạo, hộp vẫn khóa đến khi ghi xong', async () => {
      const post = createDeferred<void>();
      const { writes } = await openCreate({
        handler: ({ method }, serve) =>
          method === 'POST' ? post.promise.then(serve) : NOT_HANDLED,
      });
      const form = dialog().querySelector('form')!;
      act(() => {
        fireEvent.submit(form);
        fireEvent.submit(form);
      });
      await settle();
      expect(writes().length).toBe(1);
      expect(cancelButton().disabled).toBe(true);
    });

    it('10-11.S4j: onSubmit và onClose của lần mở trước không có tác dụng', async () => {
      const { writes } = await openCreate();
      const stale = lastModal();
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy' }));
      await waitForSafe(noDialog, 'Phải đóng hộp');
      await clickReady('Tạo khách hàng');
      act(() => {
        stale.onSubmit({
          kind: 'create',
          openSeq: stale.target.openSeq,
          input: {
            name: 'Tên Gửi Muộn',
            alias: null,
            register_address: 'Số 9',
            email: null,
            level: null,
            active: true,
          },
        } as never);
        stale.onClose();
      });
      await settle();
      expect([writes().length, noDialog()]).toEqual([0, false]);
    });

    it('10-11.S5d: tạo xong mà danh sách về cùng mốc với lần ghi thì nút Tạo còn khóa, tải lại thì mở', async () => {
      let sameTime = false;
      const { gets, writes } = await openCreate({
        handler: (request, serve) => {
          if (request.method === 'POST') sameTime = true;
          return request.method === 'GET' && sameTime ? serve() : NOT_HANDLED;
        },
      });
      fireEvent.click(saveButton());
      await waitForSafe(() => pageShows(RELOAD_FAILED), 'Phải báo chưa tải lại được');
      expect(pageButton('Tạo khách hàng').disabled).toBe(true);
      sameTime = false;
      const before = gets('/customers').length;
      fireEvent.click(pageButton('Tải lại'));
      await waitForSafe(() => !pageButton('Tạo khách hàng').disabled, 'Phải mở khóa');
      expect([gets('/customers').length, writes().length]).toEqual([before + 1, 1]);
    });

    it('10-11.S5e: tạo xong mở ngay CU-02 khi danh sách chưa tải lại được thì chi tiết tự mở khóa', async () => {
      let fail = false;
      const { router } = await openCreate({
        handler: (request) => {
          if (request.method === 'POST') fail = true;
          if (isList(request) && fail) throw apiError(500, 'INTERNAL_ERROR');
          return NOT_HANDLED;
        },
      });
      fireEvent.click(saveButton());
      await waitForSafe(() => pageShows(RELOAD_FAILED), 'Danh sách phải đang chờ');
      act(() => router().navigate('/khach-hang/900'));
      await screen.findByTestId('customer-info');
      await waitForSafe(
        () => !pageButton('Sửa thông tin').disabled,
        'GET chi tiết mới hơn mốc ghi thì phải mở khóa',
      );
    });

    it('10-11.S5f: danh sách chưa tải xong thì nút Tạo khóa', async () => {
      const list = createDeferred<void>();
      mockCustomerApi({
        handler: (request, serve) => (isList(request) ? list.promise.then(serve) : NOT_HANDLED),
      });
      renderCustomers();
      await waitForSafe(() => hasButton('Tạo khách hàng'), 'Trang phải dựng xong');
      expect(pageButton('Tạo khách hàng').disabled).toBe(true);
      list.resolve();
      await waitForSafe(() => !pageButton('Tạo khách hàng').disabled, 'Tải xong thì phải mở');
    });

    describe.each([403, 404] as const)('listCustomers trả %i', (status) => {
      const deniedError = () => apiError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND');

      it(`10-11.S6f (${status}): đang tạo thì đóng hộp, xóa cache và dòng cũ, chờ bấm thử lại`, async () => {
        let denied = false;
        const { queryClient, gets } = await openCreate({
          handler: (request) => {
            if (isList(request) && denied) throw deniedError();
            return NOT_HANDLED;
          },
        });
        denied = true;
        act(() => refetchInBackground(queryClient, LIST_KEY));
        await waitForSafe(noDialog, 'Hộp tạo phải đóng');
        expectSafe(
          queryClient.getQueryData(LIST_KEY) === undefined &&
            !pageShows('Khách Hai Mươi') &&
            !pageShows('Tên Vừa Lưu'),
          'Cache, dòng cũ và nháp phải mất',
        );
        expect(pageButton('Tạo khách hàng').disabled).toBe(true);
        const count = gets('/customers').length;
        await settle();
        expect(gets('/customers').length).toBe(count);
        denied = false;
        fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
        await screen.findByTestId('customer-row-20');
        expect(gets('/customers').length).toBe(count + 1);
      });

      it(`10-11.S6g (${status}): sau khi báo đã tạo thì xóa hẳn tên và nút mở khách hàng, thử lại chờ hay lỗi 500 cũng không hiện lại`, async () => {
        const retryGate = createDeferred<void>();
        let step: 'ok' | 'denied' | 'retry' = 'ok';
        const { queryClient } = await openCreate({
          handler: (request) => {
            if (!isList(request) || step === 'ok') return NOT_HANDLED;
            if (step === 'retry') return retryGate.promise;
            step = 'retry';
            throw deniedError();
          },
        });
        fireEvent.click(saveButton());
        await waitForSafe(() => hasButton('Mở khách hàng'), 'Phải báo đã tạo');
        const gone = () => !pageShows('Tên Vừa Lưu') && !hasButton('Mở khách hàng');
        step = 'denied';
        act(() => refetchInBackground(queryClient, LIST_KEY));
        fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));
        await settle();
        expectSafe(gone(), 'GET thử lại còn chờ thì tên không được hiện lại');
        await act(async () => {
          retryGate.reject(apiError(500, 'INTERNAL_ERROR'));
          await Promise.resolve();
        });
        await screen.findByRole('button', { name: 'Thử lại' });
        expectSafe(gone(), 'GET thử lại lỗi 500 thì tên không được hiện lại');
      });
    });
  });
});
