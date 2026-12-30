import { MantineProvider } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { ApiRequestError, type BankTicketView, type TicketDetail } from '@vpm/api-client';
import type { MeDto } from '@vpm/shared';
import { Activity, useEffect, useLayoutEffect, type ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, chai, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { waitForSafe } from '../../test/helpers/safe-dom';
import { makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import type { DemoActionEvent } from '../demo-bridge';
import { seedData } from '../mock/db/seed';
import { toBankTicketView, toTicketDetail } from '../mock/db/selectors';
import { clearDemoAction, useDemoAction } from '../mock/ui/events';
import { ApprovalDetailPage } from '../pages/approvals/ApprovalDetailPage';
import { BankSignDetailPage } from '../pages/bank/BankSignDetailPage';
import { MyTicketDetailPage } from '../pages/ktv/MyTicketDetailPage';
import { queryClient } from '../queries/query-client';
import { vpmTheme } from '../theme/theme';
import { SessionProvider } from './SessionProvider';
import { useSession } from './useSession';

const NOW = new Date('2026-12-14T08:00:00.000Z');
const db = seedData(NOW.toISOString());
const stored = db.tickets[0]!;

const common = {
  id: 301,
  ticket_no: 'T-TEST-301',
  customer_name: 'Khách hàng thử',
  signature_stage: 'AT_APPROVAL',
  engineer_id: 94,
  engineer_name: 'KTV thử',
  problem_description: 'Hiện tượng thử',
  service_details: 'Xử lý thử',
  fault_cause: 'OTR',
  solution_status: 'SWUP',
  signs: [],
} as const;

const approvalDetail: TicketDetail = {
  ...toTicketDetail(db, stored, NOW),
  ...common,
  signs: [],
  status: 'APPROVAL',
  customer_id: 5,
  station_id: 1,
  branch_id: 6,
};
const solvingDetail: TicketDetail = { ...approvalDetail, status: 'SOLVING' };
const bankView: BankTicketView = {
  ...toBankTicketView(db, stored, NOW),
  ...common,
  signs: [],
  status: 'APPROVAL',
};

const userA = (role: string, station = 1): MeDto =>
  makeMe({ id: 94, roles: [role], stations: { all: false, ids: [station] } });
const userD = makeMe({
  id: 95,
  roles: ['COORD'],
  stations: { all: false, ids: [2] },
  csrf_token: 'csrf-test-d',
});

function flushTurn(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

beforeEach(() => {
  vi.stubEnv('VITE_MOCK_API', '1');
  queryClient.clear();
  clearDemoAction();
  vi.spyOn(notifications, 'show').mockReturnValue('id');
  // jsdom không có scrollIntoView, màn KTV cuộn tới cảnh báo khi thiếu trường.
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
  // jsdom không có canvas.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => {},
    clearRect: () => {},
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 300, 120),
  );
});

afterEach(() => {
  queryClient.clear();
  clearDemoAction();
  http.setCsrfToken(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** `http.request` giả: GET /me và lệnh ghi do ca tự thả, GET chi tiết trả ngay. */
function setupHttp(detail: TicketDetail | BankTicketView) {
  const meGates: ReturnType<typeof createDeferred<MeDto>>[] = [];
  const writes: string[] = [];
  let detailReads = 0;
  const writeGates: ReturnType<typeof createDeferred<unknown>>[] = [];
  vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
    if (method === 'GET' && path === '/me') {
      const gate = createDeferred<MeDto>();
      meGates.push(gate);
      return gate.promise;
    }
    if (method === 'GET' && path === '/tickets/301') {
      detailReads += 1;
      return Promise.resolve(detail);
    }
    if (method === 'GET') {
      return Promise.reject(new Error('GET ngoài dự kiến'));
    }
    // Lệnh chuyển trạng thái dùng chung một đường dẫn, nên phải ghi cả trạng thái đích.
    const target = path.endsWith('/transition')
      ? ` -> ${String((opts?.body as { to?: unknown } | undefined)?.to)}`
      : '';
    writes.push(`${method} ${path}${target}`);
    const gate = createDeferred<unknown>();
    writeGates.push(gate);
    return gate.promise;
  });
  return {
    meGates,
    writes,
    detailReads: () => detailReads,
    async failWrite(n: number, error: Error) {
      await act(async () => {
        writeGates[n - 1]!.reject(error);
        await flushTurn();
        await flushTurn();
      });
    },
    async answerMe(n: number, me: MeDto) {
      await waitForSafe(() => meGates.length === n, 'Phải có đủ lượt GET /me');
      await act(async () => {
        meGates[n - 1]!.resolve(me);
        await flushTurn();
      });
    },
    async answerWrite(n: number, result: unknown) {
      await act(async () => {
        writeGates[n - 1]!.resolve(result);
        await flushTurn();
        await flushTurn();
      });
    },
  };
}

function renderApp(page: ReactElement) {
  const demoEvents: (DemoActionEvent | null)[] = [];
  let session: ReturnType<typeof useSession> | null = null;

  /** Đứng ngoài phiên, ghi mọi giá trị kho demo từng hiện ra. */
  function DemoLog() {
    const event = useDemoAction();
    useEffect(() => {
      demoEvents.push(event);
    }, [event]);
    return null;
  }

  function Screen() {
    const current = useSession();
    // Layout effect: ghi cùng lúc màn đổi, ca đợi màn xong là có bản mới.
    useLayoutEffect(() => {
      session = current;
    });
    const ready =
      current.status === 'authenticated' && !current.isLoggingOut && !current.isRevalidating;
    return (
      <div data-testid="screen">
        {!ready ? (
          current.status
        ) : current.me?.id === 94 ? (
          <div key={current.scopeSeq}>{page}</div>
        ) : (
          'user-d'
        )}
      </div>
    );
  }

  const tree = (mode: 'visible' | 'hidden') => (
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={queryClient}>
        <DemoLog />
        <Activity mode={mode}>
          <SessionProvider>
            <MemoryRouter initialEntries={['/301']}>
              <Routes>
                <Route path="/:id" element={<Screen />} />
              </Routes>
            </MemoryRouter>
          </SessionProvider>
        </Activity>
      </QueryClientProvider>
    </MantineProvider>
  );
  const view = render(tree('visible'));
  return {
    view,
    demoEvents,
    getSession: () => session!,
    reconnect: () => {
      view.rerender(tree('hidden'));
      view.rerender(tree('visible'));
    },
  };
}

type DemoEvents = readonly (DemoActionEvent | null)[];

/** So đủ trường, không phụ thuộc thứ tự trường, và không in tên người khi đỏ. */
function expectEvents(actual: DemoEvents, expected: DemoEvents) {
  const flat = (events: DemoEvents) =>
    JSON.stringify(events.map((event) => event && Object.entries(event).sort()));
  expectSafe(
    chai.util.eql(actual, expected) && flat(actual) === flat(expected),
    'Phải có đúng các sự kiện demo mong đợi',
  );
}

function drawSignature() {
  const canvas = screen.getByLabelText('Khung vẽ chữ ký tay');
  fireEvent.pointerDown(canvas, { clientX: 15, clientY: 24, pointerId: 1 });
  fireEvent.pointerMove(canvas, { clientX: 90, clientY: 60, pointerId: 1 });
  fireEvent.pointerUp(canvas, { clientX: 90, clientY: 60, pointerId: 1 });
}

/** Kết quả ghi khác bản trước ở mọi trường sự kiện demo dùng, trừ `id`: lấy nhầm bản trước thì đỏ. */
const AFTER = {
  ticket_no: 'T-TEST-301-SAU',
  customer_name: 'Khách hàng thử sau ghi',
  engineer_id: 96,
  engineer_name: 'KTV thử sau ghi',
} as const;

interface ScreenRow {
  name: string;
  role: string;
  page: ReactElement;
  detail: TicketDetail | BankTicketView;
  result: TicketDetail | BankTicketView;
  submit: () => Promise<void>;
  sent: string;
  event: DemoActionEvent;
  notified: number;
}

const SCREENS: ScreenRow[] = [
  {
    name: 'màn duyệt, lưu nhận xét',
    role: 'COORD',
    page: <ApprovalDetailPage />,
    detail: approvalDetail,
    result: {
      ...approvalDetail,
      ...AFTER,
      customer_id: 7,
      branch_id: 8,
      review_comment: 'Nhận xét thử',
    },
    submit: async () => {
      fireEvent.click(await screen.findByTestId('approval-save-review-btn'));
    },
    sent: 'PUT /tickets/301/review-comment',
    event: {
      kind: 'REVIEW_COMMENT_SAVED',
      ticket_id: 301,
      ticket_no: 'T-TEST-301-SAU',
      customer_id: 7,
      customer_name: 'Khách hàng thử sau ghi',
      branch_id: 8,
    },
    notified: 1,
  },
  {
    name: 'màn ngân hàng, ký xác nhận',
    role: 'CUSTOMER_SIGNER',
    page: <BankSignDetailPage />,
    detail: bankView,
    result: { ...bankView, ...AFTER, status: 'SUCCESS' },
    submit: async () => {
      fireEvent.change(await screen.findByLabelText(/Họ tên người ký/), {
        target: { value: 'Người ký thử' },
      });
      fireEvent.change(screen.getByLabelText(/Chức vụ/), { target: { value: 'Chức vụ thử' } });
      fireEvent.change(screen.getByLabelText(/Số điện thoại/), { target: { value: '0900000000' } });
      fireEvent.click(screen.getByTestId('bank-sign-open-btn'));
      // Hộp ký gắn sẵn nhưng ẩn, chưa hiện thì bỏ mọi nét vẽ.
      const done = await screen.findByRole('button', { name: 'Xong' });
      drawSignature();
      fireEvent.click(done);
    },
    sent: 'POST /tickets/301/signs',
    event: { kind: 'SIGNED', ticket_id: 301, ticket_no: 'T-TEST-301-SAU' },
    notified: 0,
  },
  {
    name: 'màn ngân hàng, trả lại',
    role: 'CUSTOMER_SIGNER',
    page: <BankSignDetailPage />,
    detail: bankView,
    result: { ...bankView, ...AFTER, status: 'REJECTED' },
    submit: async () => {
      fireEvent.click(await screen.findByTestId('bank-reject-open-btn'));
      fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận trả lại' }));
    },
    sent: 'POST /tickets/301/reject',
    event: {
      kind: 'REJECTED',
      ticket_id: 301,
      ticket_no: 'T-TEST-301-SAU',
      engineer_id: 96,
      engineer_name: 'KTV thử sau ghi',
    },
    notified: 0,
  },
];

describe.each(SCREENS)('$name: kết quả của phạm vi cũ không tạo thông báo demo', (row) => {
  async function submitAsA() {
    const net = setupHttp(row.detail);
    const app = renderApp(row.page);
    await net.answerMe(1, userA(row.role));
    await row.submit();
    await waitForSafe(
      () => JSON.stringify(net.writes) === JSON.stringify([row.sent]),
      'Phải gửi đúng các lệnh ghi',
    );
    return { net, app };
  }

  it('ngắt, lệnh cũ trả 200 trước khi boot xác nhận người khác -> không có sự kiện', async () => {
    const { net, app } = await submitAsA();
    app.reconnect();
    await waitForSafe(() => net.meGates.length === 2, 'Phải có đủ lượt GET /me');
    await net.answerWrite(1, row.result);
    expectEvents(app.demoEvents, [null]);

    await net.answerMe(2, userD);
    expectSafe(screen.getByTestId('screen').textContent === 'user-d', 'Màn phải là user-d');
    expectEvents(app.demoEvents, [null]);
    expect(vi.mocked(notifications.show).mock.calls.length).toBe(0);
    expect(net.writes).toEqual([row.sent]);
  });

  it('ngắt, lệnh cũ trả 200 sau khi boot xác nhận người khác -> không có sự kiện', async () => {
    const { net, app } = await submitAsA();
    app.reconnect();
    await net.answerMe(2, userD);
    expectSafe(screen.getByTestId('screen').textContent === 'user-d', 'Màn phải là user-d');
    await net.answerWrite(1, row.result);
    expectEvents(app.demoEvents, [null]);
    expect(vi.mocked(notifications.show).mock.calls.length).toBe(0);
    expect(net.writes).toEqual([row.sent]);
  });

  it('phạm vi không đổi -> đúng một sự kiện', async () => {
    const { net, app } = await submitAsA();
    await net.answerWrite(1, row.result);
    await waitForSafe(() => app.demoEvents.length === 2, 'Phải phát đúng một sự kiện demo');
    expectEvents(app.demoEvents, [null, row.event]);
    expect(vi.mocked(notifications.show).mock.calls.length).toBe(row.notified);
    expect(net.writes).toEqual([row.sent]);
  });
});

describe('màn KTV, hoàn thành phiếu: lệnh nối tiếp chỉ gửi khi còn đúng phạm vi', () => {
  const PUT = 'PUT /tickets/301';
  const SOLVED = 'POST /tickets/301/transition -> SOLVED';

  async function completeAsA() {
    const net = setupHttp(solvingDetail);
    const app = renderApp(<MyTicketDetailPage />);
    await net.answerMe(1, userA('ENG'));
    fireEvent.click(await screen.findByTestId('ktv-primary-action'));
    await waitForSafe(
      () => JSON.stringify(net.writes) === JSON.stringify([PUT]),
      'Phải gửi đúng các lệnh ghi',
    );
    return { net, app };
  }

  it.each([
    ['trước', 'cùng trạm', 1],
    ['sau', 'cùng trạm', 1],
    ['sau', 'khác trạm', 2],
  ])(
    'gỡ provider cũ, gắn provider mới, PUT cũ trả 200 %s khi boot xong (%s) -> không gửi SOLVED, cache trống',
    async (when, _station, station) => {
      const { net, app } = await completeAsA();
      app.view.unmount();
      renderApp(<>station-page</>);
      if (when === 'trước') {
        await waitForSafe(() => net.meGates.length === 2, 'Phải có đủ lượt GET /me');
        await net.answerWrite(1, solvingDetail);
      }
      await net.answerMe(2, userA('ENG', station));
      if (when === 'sau') await net.answerWrite(1, solvingDetail);

      expectSafe(
        screen.getByTestId('screen').textContent === 'station-page',
        'Màn phải là station-page',
      );
      expect(net.writes).toEqual([PUT]);
      expect(queryClient.getQueryCache().findAll({ queryKey: ['tickets'] }).length).toBe(0);
    },
  );

  it('gỡ provider cũ, SOLVED cũ báo thiếu trường trước khi boot xong -> không đọc lại phiếu bằng khóa cũ', async () => {
    const { net, app } = await completeAsA();
    await net.answerWrite(1, solvingDetail);
    await waitForSafe(
      () => JSON.stringify(net.writes) === JSON.stringify([PUT, SOLVED]),
      'Phải gửi đúng các lệnh ghi',
    );
    app.view.unmount();
    renderApp(<>station-page</>);
    await waitForSafe(() => net.meGates.length === 2, 'Phải có đủ lượt GET /me');
    const readsBefore = net.detailReads();
    await net.failWrite(2, new ApiRequestError(422, 'MISSING_FIELDS', 'MISSING_FIELDS'));
    expect(net.detailReads()).toBe(readsBefore);
    expect(queryClient.getQueryCache().findAll({ queryKey: ['tickets'] }).length).toBe(0);
  });

  it('phạm vi không đổi, SOLVED báo thiếu trường -> vẫn đọc lại phiếu một lần', async () => {
    const { net } = await completeAsA();
    await net.answerWrite(1, solvingDetail);
    await waitForSafe(
      () => JSON.stringify(net.writes) === JSON.stringify([PUT, SOLVED]),
      'Phải gửi đúng các lệnh ghi',
    );
    const readsBefore = net.detailReads();
    await net.failWrite(2, new ApiRequestError(422, 'MISSING_FIELDS', 'MISSING_FIELDS'));
    await waitForSafe(
      () => net.detailReads() === readsBefore + 1,
      'Phải đọc lại phiếu đúng một lần',
    );
  });

  it('phạm vi không đổi -> gửi tiếp SOLVED đúng một lần', async () => {
    const { net } = await completeAsA();
    await net.answerWrite(1, solvingDetail);
    await waitForSafe(
      () => JSON.stringify(net.writes) === JSON.stringify([PUT, SOLVED]),
      'Phải gửi đúng các lệnh ghi',
    );
    await net.answerWrite(2, { ...solvingDetail, status: 'SOLVED' });
    expect(net.writes).toEqual([PUT, SOLVED]);
  });
});

describe('thứ tự phát và dọn thông báo demo', () => {
  const event: DemoActionEvent = { kind: 'APPROVED', ticket_id: 301, ticket_no: 'T-TEST-301' };

  it.each([
    ['đã nạp sẵn', false],
    ['chưa từng nạp', true],
  ])('mô-đun kho %s: phát rồi dọn ngay thì kho trống, chỉ phát thì còn', async (_name, cold) => {
    if (cold) vi.resetModules();
    const bridge = await import('../demo-bridge');

    bridge.notifyDemoAction(event);
    bridge.clearDemoActionOnSessionEnd();
    const store = await import('../mock/ui/events');
    await flushTurn();
    await flushTurn();
    const { result } = renderHook(() => store.useDemoAction());
    expectEvents([result.current], [null]);

    // Đối chứng: cùng khoảng chờ đó, phát mà không dọn thì kho phải có sự kiện.
    await act(async () => {
      bridge.notifyDemoAction(event);
      await flushTurn();
      await flushTurn();
    });
    expectEvents([result.current], [event]);
    store.clearDemoAction();
  });
});
