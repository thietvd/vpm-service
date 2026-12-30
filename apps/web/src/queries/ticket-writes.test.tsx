import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { TicketDetail } from '@vpm/api-client';
import type { MeDto } from '@vpm/shared';
import { Activity, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '../../test/helpers/deferred';
import { makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import { SessionProvider } from '../session/SessionProvider';
import { useSession } from '../session/useSession';
import { vpmTheme } from '../theme/theme';
import {
  useApproveTicket,
  useRejectBankTicket,
  useRejectTicket,
  useSaveReviewComment,
  useSignBank,
} from './approvals';
import { queryClient } from './query-client';
import { StaleScopeError } from './scoped-write';
import {
  useAddPart,
  useAddPhoto,
  useAssignTicket,
  useCreateTicket,
  useDeletePart,
  useDeletePhoto,
  useSignField,
  useTransitionTicket,
  useUpdateTicket,
} from './tickets';

type Send = () => Promise<unknown>;

interface WriteRow {
  name: string;
  useWrite: () => Send;
  /** Phương thức, đường dẫn, thân và khóa chống gửi lặp mà lệnh phải gửi. */
  sent: readonly [string, string, unknown, string | undefined];
  invalidated: readonly (readonly string[])[];
  /** Hook ngân hàng không ghi chi tiết vào cache mà xóa chi tiết ngân hàng đang có. */
  bank?: true;
}

const input = { note: 'payload' } as never;
const body = { note: 'payload' };
const idempotencyKey = 'idem-1';

const AFTER_TICKET_WRITE = [
  ['tickets', 'listTickets'],
  ['tickets', 'listMyTickets'],
  ['approvals', 'listApprovals'],
  ['dashboard'],
  ['reports'],
];
const AFTER_APPROVAL_WRITE = [
  ['approvals', 'listApprovals'],
  ['tickets', 'listTickets'],
  ['tickets', 'listMyTickets'],
  ['dashboard'],
  ['reports'],
];

const AFTER_BANK_WRITE = [
  ['approvals', 'listBankApprovals'],
  ['tickets', 'listBankTickets'],
];

const ROWS: WriteRow[] = [
  {
    name: 'useCreateTicket',
    useWrite: function useWrite() {
      const { mutateAsync } = useCreateTicket();
      return () => mutateAsync({ input, idempotencyKey });
    },
    sent: ['POST', '/tickets', body, 'idem-1'],
    invalidated: AFTER_TICKET_WRITE,
  },
  {
    name: 'useAssignTicket',
    useWrite: function useWrite() {
      const { mutateAsync } = useAssignTicket();
      return () => mutateAsync({ id: 301, input });
    },
    sent: ['POST', '/tickets/301/assign', body, undefined],
    invalidated: AFTER_TICKET_WRITE,
  },
  {
    name: 'useTransitionTicket',
    useWrite: function useWrite() {
      const { mutateAsync } = useTransitionTicket();
      return () => mutateAsync({ id: 301, input });
    },
    sent: ['POST', '/tickets/301/transition', body, undefined],
    invalidated: AFTER_TICKET_WRITE,
  },
  {
    name: 'useUpdateTicket',
    useWrite: function useWrite() {
      const { mutateAsync } = useUpdateTicket();
      return () => mutateAsync({ id: 301, input });
    },
    sent: ['PUT', '/tickets/301', body, undefined],
    invalidated: AFTER_TICKET_WRITE,
  },
  {
    name: 'useAddPart',
    useWrite: function useWrite() {
      const { mutateAsync } = useAddPart();
      return () => mutateAsync({ id: 301, input, idempotencyKey });
    },
    sent: ['POST', '/tickets/301/parts', body, 'idem-1'],
    invalidated: AFTER_TICKET_WRITE,
  },
  {
    name: 'useDeletePart',
    useWrite: function useWrite() {
      const { mutateAsync } = useDeletePart();
      return () => mutateAsync({ id: 301, part_id: 7 });
    },
    sent: ['DELETE', '/tickets/301/parts/7', undefined, undefined],
    invalidated: AFTER_TICKET_WRITE,
  },
  {
    name: 'useAddPhoto',
    useWrite: function useWrite() {
      const { mutateAsync } = useAddPhoto();
      return () => mutateAsync({ id: 301, input, idempotencyKey });
    },
    sent: ['POST', '/tickets/301/files', body, 'idem-1'],
    invalidated: AFTER_TICKET_WRITE,
  },
  {
    name: 'useDeletePhoto',
    useWrite: function useWrite() {
      const { mutateAsync } = useDeletePhoto();
      return () => mutateAsync({ id: 301, file_id: 8 });
    },
    sent: ['DELETE', '/tickets/301/files/8', undefined, undefined],
    invalidated: AFTER_TICKET_WRITE,
  },
  {
    name: 'useSignField',
    useWrite: function useWrite() {
      const { mutateAsync } = useSignField();
      return () => mutateAsync({ id: 301, input, idempotencyKey });
    },
    sent: ['POST', '/tickets/301/signs', body, 'idem-1'],
    invalidated: AFTER_TICKET_WRITE,
  },
  {
    name: 'useApproveTicket',
    useWrite: function useWrite() {
      const { mutateAsync } = useApproveTicket();
      return () => mutateAsync({ id: 301, input });
    },
    sent: ['POST', '/tickets/301/approve', body, undefined],
    invalidated: AFTER_APPROVAL_WRITE,
  },
  {
    name: 'useSaveReviewComment',
    useWrite: function useWrite() {
      const { mutateAsync } = useSaveReviewComment();
      return () => mutateAsync({ id: 301, input });
    },
    sent: ['PUT', '/tickets/301/review-comment', body, undefined],
    invalidated: AFTER_APPROVAL_WRITE,
  },
  {
    name: 'useRejectTicket',
    useWrite: function useWrite() {
      const { mutateAsync } = useRejectTicket();
      return () => mutateAsync({ id: 301, input });
    },
    sent: ['POST', '/tickets/301/reject', body, undefined],
    invalidated: AFTER_APPROVAL_WRITE,
  },
  {
    name: 'useSignBank',
    useWrite: function useWrite() {
      const { mutateAsync } = useSignBank();
      return () => mutateAsync({ id: 301, input, idempotencyKey });
    },
    sent: ['POST', '/tickets/301/signs', body, 'idem-1'],
    invalidated: AFTER_BANK_WRITE,
    bank: true,
  },
  {
    name: 'useRejectBankTicket',
    useWrite: function useWrite() {
      const { mutateAsync } = useRejectBankTicket();
      return () => mutateAsync({ id: 301, input });
    },
    sent: ['POST', '/tickets/301/reject', body, undefined],
    invalidated: AFTER_BANK_WRITE,
    bank: true,
  },
];

const atStation = (id: number): MeDto => makeMe({ id: 94, stations: { all: false, ids: [id] } });

/** Bản cũ mang dấu `station-1`, để biết cache có bị ghi lại bằng kết quả của phạm vi cũ hay không. */
const oldDetail = { id: 301, marker: 'station-1' } as unknown as TicketDetail;

beforeEach(() => {
  queryClient.clear();
});

afterEach(() => {
  queryClient.clear();
  http.setCsrfToken(null);
  vi.restoreAllMocks();
});

function setup(row: WriteRow) {
  const writeResult = createDeferred<TicketDetail>();
  const meGates: ReturnType<typeof createDeferred<MeDto>>[] = [];
  const writes: unknown[][] = [];
  vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
    if (method === 'GET' && path === '/me') {
      const gate = createDeferred<MeDto>();
      meGates.push(gate);
      return gate.promise;
    }
    writes.push([method, path, opts?.body, opts?.idempotencyKey]);
    return writeResult.promise;
  });
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  const setData = vi.spyOn(queryClient, 'setQueryData');

  let send: Send | null = null;
  let session: ReturnType<typeof useSession> | null = null;

  function Writer() {
    const write = row.useWrite();
    useEffect(() => {
      send = write;
    });
    return null;
  }

  function Screen() {
    const current = useSession();
    useEffect(() => {
      session = current;
    });
    const station = current.me?.stations.ids[0];
    const ready = current.status === 'authenticated' && !current.isRevalidating;
    return (
      <div data-testid="screen">
        {ready ? `station-${station}` : current.status}
        {ready && <Writer key={current.scopeSeq} />}
      </div>
    );
  }

  const tree = (mode: 'visible' | 'hidden') => (
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={queryClient}>
        <Activity mode={mode}>
          <SessionProvider>
            <Screen />
          </SessionProvider>
        </Activity>
      </QueryClientProvider>
    </MantineProvider>
  );
  const view = render(tree('visible'));

  return {
    writes,
    meGates,
    invalidatedKeys: () => invalidate.mock.calls.map(([filters]) => filters?.queryKey),
    getSession: () => session!,
    /** Mọi lần `setQueryData` cho khóa chi tiết phiếu, kể cả hai lần cùng khóa cùng dữ liệu. */
    detailWrites: () =>
      setData.mock.calls
        .filter(([key]) => key[0] === 'tickets' && key[1] === 'getTicket')
        .map(([key, data]) => [key, data]),
    /** Giữ các lời hứa làm mới, trả hàm thả. */
    holdInvalidations() {
      const gate = createDeferred<void>();
      invalidate.mockImplementation(() => gate.promise);
      return () => gate.resolve();
    },
    /** Đổi phạm vi của chính người đang đăng nhập, không ngắt provider. */
    async refreshTo(n: number, stationId: number) {
      act(() => {
        void session!.refreshSession();
      });
      await this.answerMe(n, stationId);
    },
    reconnect: () => {
      view.rerender(tree('hidden'));
      view.rerender(tree('visible'));
    },
    /** Trả lời lượt GET /me thứ `n` (đếm từ 1) và đợi màn vào đúng trạm. */
    async answerMe(n: number, stationId: number) {
      await waitFor(() => expect(meGates.length).toBe(n));
      await act(async () => {
        meGates[n - 1]!.resolve(atStation(stationId));
        await meGates[n - 1]!.promise;
      });
      await waitFor(() =>
        expect(screen.getByTestId('screen').textContent).toBe(`station-${stationId}`),
      );
    },
    send(): Outcome {
      const outcome: Outcome = { state: 'pending', value: undefined };
      act(() => {
        send!().then(
          (value) => Object.assign(outcome, { state: 'resolved', value }),
          (error: unknown) => Object.assign(outcome, { state: 'rejected', value: error }),
        );
      });
      return outcome;
    },
    async releaseWrite() {
      await act(async () => {
        writeResult.resolve(oldDetail);
        await flushTurn();
      });
    },
  };
}

interface Outcome {
  state: 'pending' | 'resolved' | 'rejected';
  value: unknown;
}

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

const cachedDetails = () =>
  queryClient.getQueryCache().findAll({ queryKey: ['tickets', 'getTicket'] }).length;

const BANK_KEY = ['tickets', 'getBankTicket', 94, 301];
/** Chi tiết ngân hàng do phạm vi đang hiện hành tải, lệnh của phạm vi cũ không được xóa. */
const seedBankDetail = () => queryClient.setQueryData(BANK_KEY, { id: 301, marker: 'current' });

function expectStale(outcome: Outcome) {
  expect(outcome.state).toBe('rejected');
  expect(outcome.value).toBeInstanceOf(StaleScopeError);
}

describe.each(ROWS)('$name: kết quả ghi của phạm vi cũ không ra khỏi hook', (row) => {
  const expectedDetailWrites = row.bank
    ? []
    : [[['tickets', 'getTicket', 94, 301], { id: 301, marker: 'station-1' }]];

  it('ngắt provider, lệnh cũ trả 200 trước khi boot xong -> bị từ chối, cache trống khi vào trạm mới', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const outcome = t.send();
    await waitFor(() => expect(t.writes).toEqual([row.sent]));

    t.reconnect();
    await waitFor(() => expect(t.meGates.length).toBe(2));
    seedBankDetail();
    await t.releaseWrite();
    expectStale(outcome);
    expect(screen.getByTestId('screen').textContent).toBe('loading');

    await t.answerMe(2, 2);
    expect(cachedDetails()).toBe(0);
    expect(t.detailWrites()).toEqual([]);
    expect(t.invalidatedKeys()).toEqual([]);
    expect(queryClient.getQueryData(BANK_KEY)).toEqual({ id: 301, marker: 'current' });
    expect(t.writes.length).toBe(1);
  });

  it('ngắt provider, lệnh cũ trả 200 sau khi boot xong -> bị từ chối, không ghi, không làm mới', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const outcome = t.send();
    await waitFor(() => expect(t.writes).toEqual([row.sent]));

    t.reconnect();
    await t.answerMe(2, 2);
    seedBankDetail();
    await t.releaseWrite();
    expectStale(outcome);
    expect(cachedDetails()).toBe(0);
    expect(t.detailWrites()).toEqual([]);
    expect(t.invalidatedKeys()).toEqual([]);
    expect(queryClient.getQueryData(BANK_KEY)).toEqual({ id: 301, marker: 'current' });
    expect(t.writes.length).toBe(1);
  });

  it('cùng người đổi phạm vi, không ngắt provider -> bị từ chối, không ghi, không làm mới', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const outcome = t.send();
    await waitFor(() => expect(t.writes).toEqual([row.sent]));

    await t.refreshTo(2, 2);
    seedBankDetail();
    await t.releaseWrite();
    expectStale(outcome);
    expect(cachedDetails()).toBe(0);
    expect(t.detailWrites()).toEqual([]);
    expect(t.invalidatedKeys()).toEqual([]);
    expect(queryClient.getQueryData(BANK_KEY)).toEqual({ id: 301, marker: 'current' });
    expect(t.writes.length).toBe(1);
  });

  it('phạm vi đổi trong lúc đang chờ làm mới -> bị từ chối, cache chi tiết trống', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const release = t.holdInvalidations();
    const outcome = t.send();
    await waitFor(() => expect(t.writes).toEqual([row.sent]));
    await t.releaseWrite();
    expect(t.invalidatedKeys()).toEqual(row.invalidated);
    expect(outcome.state).toBe('pending');

    await t.refreshTo(2, 2);
    expect(outcome.state).toBe('pending');
    await act(async () => {
      release();
      await flushTurn();
    });
    expectStale(outcome);
    expect(cachedDetails()).toBe(0);
    expect(t.detailWrites()).toEqual(expectedDetailWrites);
    expect(t.invalidatedKeys()).toEqual(row.invalidated);
    expect(t.writes.length).toBe(1);
  });

  it('đổi phạm vi trước khi gửi rồi giữ nguyên -> ghi đúng một lần, chờ làm mới xong mới trả đủ kết quả', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    await t.refreshTo(2, 2);
    expect(t.getSession().getScopeGeneration()).toBe(1);
    seedBankDetail();
    const release = t.holdInvalidations();
    const outcome = t.send();
    await waitFor(() => expect(t.writes).toEqual([row.sent]));
    await t.releaseWrite();
    expect(t.invalidatedKeys()).toEqual(row.invalidated);
    expect(outcome.state).toBe('pending');

    await act(async () => {
      release();
      await flushTurn();
    });
    expect(outcome).toEqual({ state: 'resolved', value: { id: 301, marker: 'station-1' } });
    expect(t.detailWrites()).toEqual(expectedDetailWrites);
    expect(cachedDetails()).toBe(row.bank ? 0 : 1);
    expect(queryClient.getQueryData(BANK_KEY)).toEqual(
      row.bank ? undefined : { id: 301, marker: 'current' },
    );
    expect(t.invalidatedKeys()).toEqual(row.invalidated);
    expect(t.writes.length).toBe(1);
  });

  it('phạm vi không đổi, kể cả khi vừa hỏi lại phiên -> ghi chi tiết và làm mới đủ các danh sách', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const outcome = t.send();
    await waitFor(() => expect(t.writes).toEqual([row.sent]));

    await t.refreshTo(2, 1);
    await t.releaseWrite();
    expect(outcome).toEqual({ state: 'resolved', value: { id: 301, marker: 'station-1' } });
    expect(t.detailWrites()).toEqual(expectedDetailWrites);
    expect(cachedDetails()).toBe(row.bank ? 0 : 1);
    expect(t.invalidatedKeys()).toEqual(row.invalidated);
    expect(t.writes.length).toBe(1);
  });
});
