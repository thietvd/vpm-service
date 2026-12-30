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
import { useApproveTicket, useRejectTicket, useSaveReviewComment } from './approvals';
import { queryClient } from './query-client';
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

type Send = () => Promise<TicketDetail>;

interface WriteRow {
  name: string;
  useWrite: () => Send;
  /** Phương thức, đường dẫn, thân và khóa chống gửi lặp mà lệnh phải gửi. */
  sent: readonly [string, string, unknown, string | undefined];
  invalidated: readonly (readonly string[])[];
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
  vi.spyOn(http, 'request').mockImplementation(((method, path, opts) => {
    if (method === 'GET' && path === '/me') {
      const gate = createDeferred<MeDto>();
      meGates.push(gate);
      return gate.promise;
    }
    writes.push([method, path, opts?.body, opts?.idempotencyKey]);
    return writeResult.promise;
  }) as typeof http.request);
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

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
    send(): Promise<TicketDetail> {
      let pending!: Promise<TicketDetail>;
      act(() => {
        pending = send!();
      });
      return pending;
    },
    /** `mutateAsync` chỉ xong sau khi `onSuccess` xong, nên sau hàm này mọi việc ghi cache đã chạy. */
    async releaseWrite(pending: Promise<TicketDetail>) {
      await act(async () => {
        writeResult.resolve(oldDetail);
        expect((await pending).id).toBe(301);
      });
    },
  };
}

const cachedDetails = () =>
  queryClient.getQueryCache().findAll({ queryKey: ['tickets', 'getTicket'] }).length;

describe.each(ROWS)('$name: kết quả ghi của phạm vi cũ không vào cache', (row) => {
  it('ngắt provider, lệnh cũ trả 200 trước khi boot xong -> cache chi tiết trống khi vào trạm mới', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const pending = t.send();
    await waitFor(() => expect(t.writes).toEqual([row.sent]));

    t.reconnect();
    await waitFor(() => expect(t.meGates.length).toBe(2));
    await t.releaseWrite(pending);
    expect(screen.getByTestId('screen').textContent).toBe('loading');
    expect(cachedDetails()).toBe(0);

    await t.answerMe(2, 2);
    expect(cachedDetails()).toBe(0);
    expect(t.invalidatedKeys()).toEqual([]);
    expect(t.writes.length).toBe(1);
  });

  it('ngắt provider, lệnh cũ trả 200 sau khi boot xong -> không ghi, không làm mới', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const pending = t.send();
    await waitFor(() => expect(t.writes).toEqual([row.sent]));

    t.reconnect();
    await t.answerMe(2, 2);
    await t.releaseWrite(pending);
    expect(cachedDetails()).toBe(0);
    expect(t.invalidatedKeys()).toEqual([]);
    expect(t.writes.length).toBe(1);
  });

  it('cùng người đổi phạm vi, không ngắt provider -> không ghi, không làm mới', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const pending = t.send();
    await waitFor(() => expect(t.writes).toEqual([row.sent]));

    act(() => {
      void t.getSession().refreshSession();
    });
    await t.answerMe(2, 2);
    await t.releaseWrite(pending);
    expect(cachedDetails()).toBe(0);
    expect(t.invalidatedKeys()).toEqual([]);
    expect(t.writes.length).toBe(1);
  });

  it('phạm vi không đổi, kể cả khi vừa hỏi lại phiên -> ghi chi tiết và làm mới đủ các danh sách', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const pending = t.send();
    await waitFor(() => expect(t.writes).toEqual([row.sent]));

    act(() => {
      void t.getSession().refreshSession();
    });
    await t.answerMe(2, 1);
    await t.releaseWrite(pending);
    expect(cachedDetails()).toBe(1);
    expect(queryClient.getQueryData(['tickets', 'getTicket', 94, 301])).toEqual({
      id: 301,
      marker: 'station-1',
    });
    expect(t.invalidatedKeys()).toEqual(row.invalidated);
    expect(t.writes.length).toBe(1);
  });
});
