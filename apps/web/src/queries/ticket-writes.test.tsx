import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { ApiRequestError, type TicketDetail } from '@vpm/api-client';
import type { MeDto } from '@vpm/shared';
import { Activity, useLayoutEffect } from 'react';
import { afterEach, beforeEach, chai, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { waitForSafe } from '../../test/helpers/safe-dom';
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

/** Đủ mọi trường của `TicketDetail` (thiếu thì sai kiểu), mỗi trường một giá trị, để lẫn hai trường là thấy. */
const DETAIL_FIELDS: Record<Exclude<keyof TicketDetail, 'id'>, true> = {
  ticket_no: true,
  status: true,
  source: true,
  ticket_type: true,
  customer_id: true,
  customer_name: true,
  station_id: true,
  branch_id: true,
  branch_name: true,
  equipment_id: true,
  equipment_type: true,
  terminal_no: true,
  serial_no: true,
  engineer_id: true,
  engineer_name: true,
  tms_closed_at: true,
  call_in_time: true,
  slm_appointment_time: true,
  due_at: true,
  is_overtime: true,
  signature_stage: true,
  submission_no: true,
  reference_no: true,
  branch_address: true,
  contact_name: true,
  contact_phone: true,
  tower: true,
  warranty_end: true,
  fault_level: true,
  fault_description: true,
  cit_appointment_time: true,
  email_message_id: true,
  assigned_at: true,
  receiving_time: true,
  setoff_time: true,
  arrive_time: true,
  start_time: true,
  completion_time: true,
  submitted_at: true,
  approved_at: true,
  problem_description: true,
  service_details: true,
  fault_cause: true,
  solution_status: true,
  pauses: true,
  parts: true,
  files: true,
  signs: true,
  satisfaction: true,
  customer_review_comment: true,
  review_comment: true,
  history: true,
  steps: true,
  log: true,
  appointments: true,
  notes: true,
  sla: true,
};
const writeDetail = {
  id: 301,
  ...Object.fromEntries(Object.keys(DETAIL_FIELDS).map((field) => [field, `value of ${field}`])),
} as unknown as TicketDetail;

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
    // Layout effect: ghi cùng lúc màn đổi, ca đợi màn xong là có bản mới.
    useLayoutEffect(() => {
      send = write;
    });
    return null;
  }

  function Screen() {
    const current = useSession();
    useLayoutEffect(() => {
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
    /** Giữ riêng từng lời hứa làm mới, trả hàm thả lần thứ `n` (đếm từ 0), bỏ trống thì thả hết. */
    holdInvalidations() {
      const gates: ReturnType<typeof createDeferred<void>>[] = [];
      invalidate.mockImplementation(() => {
        const gate = createDeferred<void>();
        gates.push(gate);
        return gate.promise;
      });
      return (n?: number) => {
        for (const gate of n === undefined ? gates : [gates[n]!]) gate.resolve();
      };
    },
    /** Đổi phạm vi của chính người đang đăng nhập, không ngắt provider. */
    async refreshTo(n: number, stationId: number) {
      act(() => {
        void session!.refreshSession();
      });
      await this.answerMe(n, stationId);
    },
    unmount: view.unmount,
    reconnect: () => {
      view.rerender(tree('hidden'));
      view.rerender(tree('visible'));
    },
    /** Trả lời lượt GET /me thứ `n` (đếm từ 1) và đợi màn vào đúng trạm. */
    async answerMe(n: number, stationId: number) {
      await waitForSafe(() => meGates.length === n, 'Phải có đủ lượt GET /me');
      await act(async () => {
        meGates[n - 1]!.resolve(atStation(stationId));
        await meGates[n - 1]!.promise;
      });
      await waitForSafe(
        () => screen.getByTestId('screen').textContent === `station-${stationId}`,
        'Màn phải vào đúng trạm',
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
    async failWrite(error: Error) {
      await act(async () => {
        writeResult.reject(error);
        await flushTurn();
      });
    },
    async releaseWrite() {
      await act(async () => {
        // Bản sao riêng: mã sửa thẳng vào phản hồi thì mẫu mong đợi không đổi theo.
        writeResult.resolve(structuredClone(writeDetail));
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

const DETAIL_KEY = ['tickets', 'getTicket', 94, 301];
const cachedDetails = () =>
  queryClient
    .getQueryCache()
    .findAll({ queryKey: ['tickets', 'getTicket'] })
    .map(({ queryKey, state }) => [queryKey, state.data]);

const BANK_KEY = ['tickets', 'getBankTicket', 94, 301];
/** Chi tiết ngân hàng do phạm vi đang hiện hành tải, lệnh của phạm vi cũ không được xóa. */
const seedBankDetail = () => queryClient.setQueryData(BANK_KEY, { id: 301, marker: 'current' });

function expectStale(outcome: Outcome) {
  expect(outcome.state).toBe('rejected');
  expectSafe(outcome.value instanceof StaleScopeError, 'Phải bị từ chối bằng StaleScopeError');
}

/**
 * So mà không in chi tiết phiếu khi đỏ. `eql` phân biệt `undefined` với `null`; JSON bắt trường kế
 * thừa, vốn không đi theo thân yêu cầu.
 */
const sameData = (actual: unknown, expected: unknown): boolean =>
  chai.util.eql(actual, expected) && JSON.stringify(actual) === JSON.stringify(expected);

function expectBankDetail(expected: 'current' | 'removed') {
  expectSafe(
    sameData(
      queryClient.getQueryData(BANK_KEY),
      expected === 'current' ? { id: 301, marker: 'current' } : undefined,
    ),
    'Chi tiết ngân hàng trong cache phải đúng như mong đợi',
  );
}

/** Mỗi lần gọi là một đối tượng mới, mỗi trường một giá trị. */
const missingFields = () =>
  new ApiRequestError(422, 'MISSING_FIELDS', 'message of error', { fields: ['fault_cause'] });
const errorFields = ({ name, message, status, code, details }: ApiRequestError) => [
  name,
  message,
  status,
  code,
  details,
];

function expectResolved(outcome: Outcome) {
  expect(outcome.state).toBe('resolved');
  expectSafe(sameData(outcome.value, writeDetail), 'Kết quả phải đủ mọi trường của lệnh');
}

describe.each(ROWS)('$name: kết quả ghi của phạm vi cũ không ra khỏi hook', (row) => {
  const expectedDetails = row.bank ? [] : [[DETAIL_KEY, writeDetail]];

  it('ngắt provider, lệnh cũ trả 200 trước khi boot xong -> bị từ chối, cache trống khi vào trạm mới', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const outcome = t.send();
    await waitForSafe(() => sameData(t.writes, [row.sent]), 'Phải gửi đúng một lệnh ghi');

    t.reconnect();
    await waitForSafe(() => t.meGates.length === 2, 'Phải có đủ lượt GET /me');
    seedBankDetail();
    await t.releaseWrite();
    expectStale(outcome);
    expectSafe(
      screen.getByTestId('screen').textContent === 'loading',
      'Phiên mới phải chưa boot xong',
    );

    await t.answerMe(2, 2);
    expect(cachedDetails().length).toBe(0);
    expect(t.detailWrites().length).toBe(0);
    expect(t.invalidatedKeys()).toEqual([]);
    expectBankDetail('current');
    expect(t.writes.length).toBe(1);
  });

  it('ngắt provider, lệnh cũ trả 200 sau khi boot xong -> bị từ chối, không ghi, không làm mới', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const outcome = t.send();
    await waitForSafe(() => sameData(t.writes, [row.sent]), 'Phải gửi đúng một lệnh ghi');

    t.reconnect();
    await t.answerMe(2, 2);
    seedBankDetail();
    await t.releaseWrite();
    expectStale(outcome);
    expect(cachedDetails().length).toBe(0);
    expect(t.detailWrites().length).toBe(0);
    expect(t.invalidatedKeys()).toEqual([]);
    expectBankDetail('current');
    expect(t.writes.length).toBe(1);
  });

  it('cùng người đổi phạm vi, không ngắt provider -> bị từ chối, không ghi, không làm mới', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const outcome = t.send();
    await waitForSafe(() => sameData(t.writes, [row.sent]), 'Phải gửi đúng một lệnh ghi');

    await t.refreshTo(2, 2);
    seedBankDetail();
    await t.releaseWrite();
    expectStale(outcome);
    expect(cachedDetails().length).toBe(0);
    expect(t.detailWrites().length).toBe(0);
    expect(t.invalidatedKeys()).toEqual([]);
    expectBankDetail('current');
    expect(t.writes.length).toBe(1);
  });

  it('phạm vi đổi trong lúc đang chờ làm mới -> bị từ chối, cache chi tiết trống', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const release = t.holdInvalidations();
    const outcome = t.send();
    await waitForSafe(() => sameData(t.writes, [row.sent]), 'Phải gửi đúng một lệnh ghi');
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
    expect(cachedDetails().length).toBe(0);
    expectSafe(
      sameData(t.detailWrites(), expectedDetails),
      'Phải ghi chi tiết đúng một lần, đủ trường',
    );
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
    await waitForSafe(() => sameData(t.writes, [row.sent]), 'Phải gửi đúng một lệnh ghi');
    await t.releaseWrite();
    expect(t.invalidatedKeys()).toEqual(row.invalidated);
    expect(outcome.state).toBe('pending');

    await act(async () => {
      release();
      await flushTurn();
    });
    expectResolved(outcome);
    expectSafe(
      sameData(t.detailWrites(), expectedDetails),
      'Phải ghi chi tiết đúng một lần, đủ trường',
    );
    expectSafe(sameData(cachedDetails(), expectedDetails), 'Cache phải có đúng chi tiết phiếu');
    expectBankDetail(row.bank ? 'removed' : 'current');
    expect(t.invalidatedKeys()).toEqual(row.invalidated);
    expect(t.writes.length).toBe(1);
  });

  it.each(row.invalidated.map((key, last) => [key.join('/'), last] as const))(
    'làm mới %s xong sau cùng -> tới lúc đó mới trả kết quả',
    async (_key, last) => {
      const t = setup(row);
      await t.answerMe(1, 1);
      const release = t.holdInvalidations();
      const outcome = t.send();
      await waitForSafe(() => sameData(t.writes, [row.sent]), 'Phải gửi đúng một lệnh ghi');
      await t.releaseWrite();
      await act(async () => {
        row.invalidated.forEach((_, n) => {
          if (n !== last) release(n);
        });
        await flushTurn();
      });
      expect(outcome.state).toBe('pending');

      await act(async () => {
        release(last);
        await flushTurn();
      });
      expectResolved(outcome);
    },
  );

  it('lệnh cũ báo lỗi sau khi ngắt, trước hoặc sau khi boot xong -> nơi gọi không nhận được lỗi gốc', async () => {
    for (const when of ['trước', 'sau']) {
      const t = setup(row);
      await t.answerMe(1, 1);
      const outcome = t.send();
      await waitForSafe(() => sameData(t.writes, [row.sent]), 'Phải gửi đúng một lệnh ghi');
      t.reconnect();
      if (when === 'sau') await t.answerMe(2, 2);
      await t.failWrite(missingFields());
      expectStale(outcome);
      t.unmount();
      queryClient.clear();
      vi.restoreAllMocks();
    }
  });

  it('đổi trạm rồi mới gửi, báo lỗi sau khi đổi trạm lần nữa -> nơi gọi không nhận được lỗi gốc', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    await t.refreshTo(2, 2);
    const outcome = t.send();
    await waitForSafe(() => sameData(t.writes, [row.sent]), 'Phải gửi đúng một lệnh ghi');
    await t.refreshTo(3, 3);
    expect(t.getSession().getScopeGeneration()).toBe(2);
    await t.failWrite(missingFields());
    expectStale(outcome);
  });

  it.each([
    ['chưa đổi trạm lần nào', 0],
    ['đã đổi trạm trước khi gửi', 1],
  ])('lệnh báo lỗi khi còn đúng phạm vi, %s -> trả nguyên lỗi', async (_name, generation) => {
    const t = setup(row);
    await t.answerMe(1, 1);
    if (generation === 1) await t.refreshTo(2, 2);
    expect(t.getSession().getScopeGeneration()).toBe(generation);
    const outcome = t.send();
    await waitForSafe(() => sameData(t.writes, [row.sent]), 'Phải gửi đúng một lệnh ghi');
    const error = missingFields();
    await t.failWrite(error);
    expect(outcome.state).toBe('rejected');
    expectSafe(outcome.value === error, 'Phải trả đúng đối tượng lỗi gốc');
    expectSafe(
      sameData(errorFields(error), errorFields(missingFields())),
      'Lỗi gốc phải giữ nguyên mọi trường',
    );
  });

  it('phạm vi không đổi, kể cả khi vừa hỏi lại phiên -> ghi chi tiết và làm mới đủ các danh sách', async () => {
    const t = setup(row);
    await t.answerMe(1, 1);
    const outcome = t.send();
    await waitForSafe(() => sameData(t.writes, [row.sent]), 'Phải gửi đúng một lệnh ghi');

    await t.refreshTo(2, 1);
    await t.releaseWrite();
    expectResolved(outcome);
    expectSafe(
      sameData(t.detailWrites(), expectedDetails),
      'Phải ghi chi tiết đúng một lần, đủ trường',
    );
    expectSafe(sameData(cachedDetails(), expectedDetails), 'Cache phải có đúng chi tiết phiếu');
    expect(t.invalidatedKeys()).toEqual(row.invalidated);
    expect(t.writes.length).toBe(1);
  });
});
