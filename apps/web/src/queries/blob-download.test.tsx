import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { createFakeSession, makeMe, type FakeSessionController } from '../../test/helpers/session';
import { saveBlob } from '../api/save-blob';
import { useBlobDownload, type BlobDownloadResult } from './blob-download';

vi.mock('../api/save-blob', () => ({ saveBlob: vi.fn() }));

const saved = vi.mocked(saveBlob);
const FILE = new Blob(['x']);
const FILE_NAME = 'tep-mau.xlsx';

const viewer = () => createFakeSession({ me: makeMe({ permissions: ['equipment.view'] }) });

/** Mỗi lần gửi yêu cầu có một phản hồi riêng để ca tự quyết lúc trả. */
function setup(session: FakeSessionController = viewer(), reactStrictMode = false) {
  const sent: { signal: AbortSignal; reply: PromiseWithResolvers<Blob> }[] = [];
  const hook = renderHook(() => useBlobDownload('equipment.view'), {
    wrapper: session.createWrapper(),
    reactStrictMode,
  });
  const start = (): Promise<BlobDownloadResult> =>
    hook.result.current.download({
      request: (signal) => {
        const reply = createDeferred<Blob>();
        sent.push({ signal, reply });
        return reply.promise;
      },
      fileName: FILE_NAME,
    });
  /** Bắt đầu tải và giữ phản hồi lại. */
  const begin = () => {
    let pending!: Promise<BlobDownloadResult>;
    act(() => {
      pending = start();
    });
    expectSafe(sent.length === 1, 'Phải gửi đúng một yêu cầu');
    return { pending, ...sent[0]! };
  };
  const finish = (pending: Promise<BlobDownloadResult>) => act(() => pending);
  return { ...hook, session, sent, start, begin, finish };
}

describe('useBlobDownload', () => {
  beforeEach(() => {
    saved.mockReset();
  });

  it('14-B3: gọi hai lần liền chỉ gửi một yêu cầu, lần hai báo bận, xong thì gọi lại được', async () => {
    const { result, sent, start, finish } = setup();
    let first!: Promise<BlobDownloadResult>;
    let second!: Promise<BlobDownloadResult>;
    act(() => {
      first = start();
      second = start();
    });
    expectSafe(sent.length === 1, 'Hai lần gọi liền chỉ được gửi một yêu cầu');
    expectSafe((await finish(second)).status === 'busy', 'Lần hai phải báo bận');
    expectSafe(result.current.isDownloading, 'Lần hai không được tắt trạng thái đang tải');

    sent[0]?.reply.resolve(FILE);
    expectSafe((await finish(first)).status === 'saved', 'Lần đầu phải lưu được tệp');
    expectSafe(
      saved.mock.calls.length === 1 &&
        saved.mock.calls[0]?.[0] === FILE &&
        saved.mock.calls[0][1] === FILE_NAME,
      'Phải lưu đúng tệp, đúng tên, một lần',
    );
    expectSafe(!result.current.isDownloading, 'Tải xong phải về trạng thái rảnh');

    act(() => {
      first = start();
    });
    expectSafe(sent.length === 2, 'Tải xong thì phải gọi lại được');
    sent[1]?.reply.resolve(FILE);
    await finish(first);
  });

  it('14-B3: [Ca thêm] yêu cầu lỗi thì trả đúng lỗi gốc, không lưu tệp, gọi lại được', async () => {
    const { result, sent, start, begin, finish } = setup();
    const failure = new Error('x');
    const { pending, reply } = begin();
    reply.reject(failure);
    const outcome = await finish(pending);
    expectSafe(outcome.status === 'error' && outcome.error === failure, 'Phải trả lỗi kèm lỗi gốc');
    expectSafe(saved.mock.calls.length === 0, 'Không được lưu tệp');
    expectSafe(!result.current.isDownloading, 'Lỗi xong phải về trạng thái rảnh');
    let again!: Promise<BlobDownloadResult>;
    act(() => {
      again = start();
    });
    expectSafe(sent.length === 2, 'Lỗi xong thì phải gọi lại được');
    sent[1]?.reply.resolve(FILE);
    await finish(again);
  });

  it('14-B4: gỡ màn khi đang tải thì hủy yêu cầu', () => {
    const { begin, unmount } = setup();
    const { signal } = begin();
    expectSafe(!signal.aborted, 'Đang tải thì chưa được hủy');
    unmount();
    expectSafe(signal.aborted, 'Gỡ màn phải hủy yêu cầu');
  });

  it('14-B4: [Ca thêm] StrictMode dựng, dọn rồi dựng lại vẫn tải được, gỡ màn vẫn hủy', async () => {
    const { begin, start, sent, finish, unmount } = setup(viewer(), true);
    const { pending, reply } = begin();
    reply.resolve(FILE);
    expectSafe((await finish(pending)).status === 'saved', 'Phải lưu được tệp');
    act(() => {
      void start();
    });
    expectSafe(sent[1]?.signal.aborted === false, 'Đang tải thì chưa được hủy');
    unmount();
    expectSafe(sent[1]?.signal.aborted === true, 'Gỡ màn phải hủy yêu cầu');
  });

  it.each(['resolve', 'reject'] as const)(
    '14-B4: [Ca thêm] gỡ màn rồi phản hồi mới về (%s) thì bỏ, không lưu tệp',
    async (settle) => {
      const { begin, unmount } = setup();
      const { pending, reply } = begin();
      unmount();
      if (settle === 'resolve') reply.resolve(FILE);
      else reply.reject(new Error('x'));
      expectSafe((await pending).status === 'stale', 'Kết quả phải bị bỏ');
      expectSafe(saved.mock.calls.length === 0, 'Không được lưu tệp');
    },
  );

  it.each(['resolve', 'reject'] as const)(
    '14-B5: đổi thế hệ khi đang tải rồi mới có phản hồi (%s) thì bỏ, không lưu tệp',
    async (settle) => {
      const { begin, finish, session } = setup();
      const { pending, reply } = begin();
      session.bumpScopeGeneration();
      if (settle === 'resolve') reply.resolve(FILE);
      else reply.reject(new Error('x'));
      expectSafe((await finish(pending)).status === 'stale', 'Kết quả phải bị bỏ');
      expectSafe(saved.mock.calls.length === 0, 'Không được lưu tệp');
    },
  );

  it.each(['resolve', 'reject'] as const)(
    '14-B5: [Ca thêm] mất quyền khi đang tải, cùng thế hệ (%s), thì bỏ, không lưu tệp',
    async (settle) => {
      const { begin, finish, session } = setup();
      const { pending, reply } = begin();
      session.setLiveState({ me: makeMe({ permissions: [] }) });
      if (settle === 'resolve') reply.resolve(FILE);
      else reply.reject(new Error('x'));
      expectSafe((await finish(pending)).status === 'stale', 'Kết quả phải bị bỏ');
      expectSafe(saved.mock.calls.length === 0, 'Không được lưu tệp');
    },
  );

  it.each([
    ['thiếu quyền', () => createFakeSession({ me: makeMe({ permissions: [] }) })],
    [
      'phiên đang xác thực lại',
      () =>
        createFakeSession({
          me: makeMe({ permissions: ['equipment.view'] }),
          isRevalidating: true,
        }),
    ],
  ])('14-B6: %s thì bỏ, không gửi yêu cầu', async (_name, makeSession) => {
    const { sent, start, finish } = setup(makeSession());
    let pending!: Promise<BlobDownloadResult>;
    act(() => {
      pending = start();
    });
    expectSafe(sent.length === 0, 'Không được gửi yêu cầu');
    expectSafe((await finish(pending)).status === 'stale', 'Kết quả phải bị bỏ');
  });
});
