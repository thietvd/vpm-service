import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TeamCandidateDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import coordVi from '../../i18n/vi/coord.json';
import { MOCK_ACCOUNTS, toMeDto } from '../../mock/db/accounts';
import { DEMO_TICKETS, seedData } from '../../mock/db/seed';
import { toTicketDetail, toTicketListItem } from '../../mock/db/selectors';
import { server } from '../../mock/node';
import { vpmTheme } from '../../theme/theme';
import { AssignDialog, type AssignDialogProps } from './AssignDialog';
import { TicketDetailPage } from './TicketDetailPage';
import { TicketListPage } from './TicketListPage';

const mockUseSession = vi.fn();

vi.mock('../../session/useSession', () => ({
  useSession: () => mockUseSession() as unknown,
}));

const CANDIDATES: TeamCandidateDto[] = [
  {
    id: 11,
    username: 'ktv.mb1',
    full_name: 'KTV Miền Bắc 1',
    roles: ['ENG'],
    team_id: null,
  },
  {
    id: 12,
    username: 'ktv.mb2',
    full_name: 'KTV Miền Bắc 2',
    roles: ['ENG'],
    team_id: null,
  },
];

const SAMPLE_TICKET = {
  id: 42,
  ticket_no: 'VPM-20261214-0042',
  station_id: 1,
};

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function renderDialog(
  props: Partial<AssignDialogProps> = {},
  qc: QueryClient = createQueryClient(),
) {
  const onClose = props.onClose ?? vi.fn();
  const result = render(
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={qc}>
        <AssignDialog
          opened={props.opened ?? true}
          onClose={onClose}
          ticket={props.ticket === undefined ? SAMPLE_TICKET : props.ticket}
        />
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { ...result, onClose, qc };
}

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterAll(() => {
  server.close();
});

beforeEach(() => {
  const coord = MOCK_ACCOUNTS.find((a) => a.user.username === 'dieuphoi.mb')!;
  mockUseSession.mockReturnValue({
    me: toMeDto(coord, 'csrf-test'),
    status: 'authenticated',
    roles: ['COORD'],
    getScopeGeneration: () => 0,
  });
});

afterEach(() => {
  server.resetHandlers();
});

describe('AssignDialog (M4 counts loading/error, M5 error recovery, M6 in-flight lock)', () => {
  it('M4: never displays "0 việc đang làm" while active counts are pending or errored, and supports retry', async () => {
    let countsAttempt = 0;
    let releasePending!: () => void;
    const pendingPromise = new Promise<void>((resolve) => {
      releasePending = resolve;
    });

    server.use(
      mswHttp.get('*/api/v1/teams/candidates', () => HttpResponse.json(CANDIDATES)),
      mswHttp.get('*/api/v1/tickets', async () => {
        countsAttempt += 1;
        if (countsAttempt === 1) {
          await pendingPromise;
          return HttpResponse.json(
            { code: 'INTERNAL_ERROR', message: 'Database unavailable' },
            { status: 500 },
          );
        }
        return HttpResponse.json({
          total: 1,
          items: [{ id: 100, engineer_id: 11 }],
        });
      }),
    );

    renderDialog();

    // Candidates appear while counts query is still pending
    expect(await screen.findByText('KTV Miền Bắc 1')).toBeTruthy();
    expect(screen.queryByText(/0 việc đang làm/i)).toBeNull();

    // Release pending -> 500 error
    releasePending();

    const retryBtn = await screen.findByRole('button', { name: /Thử lại/i });
    expect(retryBtn).toBeTruthy();
    expect(screen.queryByText(/0 việc đang làm/i)).toBeNull();

    // Retry succeeds -> displays accurate counts (1 for ktv.mb1, 0 for ktv.mb2)
    fireEvent.click(retryBtn);
    expect(await screen.findByText('1 việc đang làm')).toBeTruthy();
    expect(await screen.findByText('0 việc đang làm')).toBeTruthy();
  });

  it('M5: invalidates queries and locks submit on 409 stale ticket; clears selection and refetches on 422; locks submit on 403', async () => {
    const qc = createQueryClient();
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

    server.use(
      mswHttp.get('*/api/v1/teams/candidates', () => HttpResponse.json(CANDIDATES)),
      mswHttp.get('*/api/v1/tickets', () => HttpResponse.json({ total: 0, items: [] })),
      mswHttp.post('*/api/v1/tickets/:id/assign', () =>
        HttpResponse.json(
          { code: 'INVALID_STATE', message: 'Ticket already closed' },
          { status: 409 },
        ),
      ),
    );

    const first = renderDialog({}, qc);
    expect(await screen.findByText('KTV Miền Bắc 1')).toBeTruthy();
    fireEvent.click(screen.getByText('KTV Miền Bắc 1'));
    const confirmBtn = screen.getByRole('button', { name: 'Xác nhận giao việc' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(confirmBtn.hasAttribute('disabled')).toBe(true);
    });
    expect(
      invalidateSpy.mock.calls.some(
        (call) =>
          Array.isArray(call[0]?.queryKey) &&
          call[0].queryKey[0] === 'tickets' &&
          call[0].queryKey[1] === 'getTicket',
      ),
    ).toBe(true);
    expect(
      invalidateSpy.mock.calls.some(
        (call) => Array.isArray(call[0]?.queryKey) && call[0].queryKey[0] === 'dashboard',
      ),
    ).toBe(true);
    first.unmount();

    // Now test 422 ASSIGNEE_NOT_ALLOWED -> clears selection & refetches candidates
    let candidatesCalls = 0;
    server.use(
      mswHttp.get('*/api/v1/teams/candidates', () => {
        candidatesCalls += 1;
        return HttpResponse.json(CANDIDATES);
      }),
      mswHttp.get('*/api/v1/tickets', () => HttpResponse.json({ total: 0, items: [] })),
      mswHttp.post('*/api/v1/tickets/:id/assign', () =>
        HttpResponse.json(
          { code: 'ASSIGNEE_NOT_ALLOWED', message: 'Engineer not in station' },
          { status: 422 },
        ),
      ),
    );

    const second = renderDialog({}, createQueryClient());
    expect(await screen.findByText('KTV Miền Bắc 1')).toBeTruthy();
    expect(candidatesCalls).toBe(1);
    fireEvent.click(screen.getByText('KTV Miền Bắc 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận giao việc' }));

    await waitFor(() => {
      expect(candidatesCalls).toBeGreaterThanOrEqual(2);
    });
    // Selection was cleared so radio is no longer checked
    const radios = document.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(Array.from(radios).every((r) => !r.checked)).toBe(true);
    second.unmount();

    // Now test 403 FORBIDDEN -> locks submit button
    server.use(
      mswHttp.get('*/api/v1/teams/candidates', () => HttpResponse.json(CANDIDATES)),
      mswHttp.get('*/api/v1/tickets', () => HttpResponse.json({ total: 0, items: [] })),
      mswHttp.post('*/api/v1/tickets/:id/assign', () =>
        HttpResponse.json({ code: 'FORBIDDEN', message: 'Forbidden' }, { status: 403 }),
      ),
    );

    renderDialog({}, createQueryClient());
    expect(await screen.findByText('KTV Miền Bắc 1')).toBeTruthy();
    fireEvent.click(screen.getByText('KTV Miền Bắc 1'));
    const confirm403 = screen.getByRole('button', { name: 'Xác nhận giao việc' });
    fireEvent.click(confirm403);

    await waitFor(() => {
      expect(confirm403.hasAttribute('disabled')).toBe(true);
    });
  });

  it('M6: locks close, Escape, candidate switching, and double-submit while assign request is pending', async () => {
    let assignCalls = 0;
    let resolveAssign!: () => void;
    const assignDeferred = new Promise<void>((resolve) => {
      resolveAssign = resolve;
    });

    server.use(
      mswHttp.get('*/api/v1/teams/candidates', () => HttpResponse.json(CANDIDATES)),
      mswHttp.get('*/api/v1/tickets', () => HttpResponse.json({ total: 0, items: [] })),
      mswHttp.post('*/api/v1/tickets/:id/assign', async () => {
        assignCalls += 1;
        await assignDeferred;
        return HttpResponse.json({
          id: 42,
          ticket_no: 'VPM-20261214-0042',
          status: 'ASSIGN',
          engineer_id: 11,
          engineer_name: 'KTV Miền Bắc 1',
        });
      }),
    );

    const onClose = vi.fn();
    renderDialog({ onClose });

    expect(await screen.findByText('KTV Miền Bắc 1')).toBeTruthy();
    const ktv1Btn = document.querySelector<HTMLButtonElement>(
      '[data-engineer-username="ktv.mb1"]',
    )!;
    const ktv2Btn = document.querySelector<HTMLButtonElement>(
      '[data-engineer-username="ktv.mb2"]',
    )!;
    fireEvent.click(ktv1Btn);

    const confirmBtn = screen.getByRole('button', { name: 'Xác nhận giao việc' });
    // Rapid double-click must only send ONE POST /assign
    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(assignCalls).toBe(1);
    });

    // While pending: Escape does not call onClose
    fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    // Candidate switching is blocked while pending
    expect(ktv2Btn.disabled).toBe(true);
    fireEvent.click(ktv2Btn);
    const ktv1Radio = ktv1Btn.querySelector<HTMLInputElement>('input[type="radio"]')!;
    expect(ktv1Radio.checked).toBe(true);

    // Cancel button is disabled
    const cancelBtn = screen.getByRole('button', { name: 'Hủy' });
    expect(cancelBtn.hasAttribute('disabled')).toBe(true);

    // Resolve assign -> dialog closes once
    resolveAssign();
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(assignCalls).toBe(1);
  });

  it('R2-Bug4 (403): keeps lock across close and reopen for the same ticket and sends only one POST', async () => {
    let postCalls = 0;
    server.use(
      mswHttp.get('*/api/v1/teams/candidates', () => HttpResponse.json(CANDIDATES)),
      mswHttp.get('*/api/v1/tickets', () => HttpResponse.json({ total: 0, items: [] })),
      mswHttp.post('*/api/v1/tickets/:id/assign', () => {
        postCalls += 1;
        return HttpResponse.json({ code: 'FORBIDDEN', message: 'Forbidden' }, { status: 403 });
      }),
    );

    const qc = createQueryClient();
    const onClose = vi.fn();
    const { rerender } = renderDialog({ opened: true, onClose }, qc);

    expect(await screen.findByText('KTV Miền Bắc 1')).toBeTruthy();
    fireEvent.click(screen.getByText('KTV Miền Bắc 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận giao việc' }));

    await waitFor(() => {
      expect(postCalls).toBe(1);
      expect(
        screen.getByRole('button', { name: 'Xác nhận giao việc' }).hasAttribute('disabled'),
      ).toBe(true);
    });

    // Close and immediately reopen the dialog for the same ticket
    rerender(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={qc}>
          <AssignDialog opened={false} onClose={onClose} ticket={SAMPLE_TICKET} />
        </QueryClientProvider>
      </MantineProvider>,
    );
    rerender(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={qc}>
          <AssignDialog opened={true} onClose={onClose} ticket={SAMPLE_TICKET} />
        </QueryClientProvider>
      </MantineProvider>,
    );

    const reopenedConfirm = await screen.findByRole('button', { name: 'Xác nhận giao việc' });
    expect(reopenedConfirm.hasAttribute('disabled')).toBe(true);
    const ktv1Btn = document.querySelector<HTMLButtonElement>(
      '[data-engineer-username="ktv.mb1"]',
    )!;
    expect(ktv1Btn.disabled).toBe(true);
    fireEvent.click(ktv1Btn);
    fireEvent.click(reopenedConfirm);
    expect(postCalls).toBe(1);
  });

  it('R2-Bug4 (409/404): keeps lock across close and reopen before fresh ticket verification finishes and sends only one POST', async () => {
    let postCalls = 0;
    let releaseVerify!: () => void;
    const verifyDeferred = new Promise<void>((resolve) => {
      releaseVerify = resolve;
    });

    server.use(
      mswHttp.get('*/api/v1/teams/candidates', () => HttpResponse.json(CANDIDATES)),
      mswHttp.get('*/api/v1/tickets', () => HttpResponse.json({ total: 0, items: [] })),
      mswHttp.get('*/api/v1/tickets/:id', async () => {
        await verifyDeferred;
        return HttpResponse.json({ code: 'NOT_FOUND', message: 'Not found' }, { status: 404 });
      }),
      mswHttp.post('*/api/v1/tickets/:id/assign', () => {
        postCalls += 1;
        return HttpResponse.json(
          { code: 'INVALID_STATE', message: 'Ticket changed' },
          { status: 409 },
        );
      }),
    );

    const qc = createQueryClient();
    const onClose = vi.fn();
    const { rerender } = renderDialog({ opened: true, onClose }, qc);

    expect(await screen.findByText('KTV Miền Bắc 1')).toBeTruthy();
    fireEvent.click(screen.getByText('KTV Miền Bắc 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận giao việc' }));

    await waitFor(() => {
      expect(postCalls).toBe(1);
      expect(
        screen.getByRole('button', { name: 'Xác nhận giao việc' }).hasAttribute('disabled'),
      ).toBe(true);
    });

    // Close and reopen BEFORE verification request resolves
    rerender(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={qc}>
          <AssignDialog opened={false} onClose={onClose} ticket={SAMPLE_TICKET} />
        </QueryClientProvider>
      </MantineProvider>,
    );
    rerender(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={qc}>
          <AssignDialog opened={true} onClose={onClose} ticket={SAMPLE_TICKET} />
        </QueryClientProvider>
      </MantineProvider>,
    );

    const reopenedConfirm = await screen.findByRole('button', { name: 'Xác nhận giao việc' });
    expect(reopenedConfirm.hasAttribute('disabled')).toBe(true);
    const ktv1Btn = document.querySelector<HTMLButtonElement>(
      '[data-engineer-username="ktv.mb1"]',
    )!;
    expect(ktv1Btn.disabled).toBe(true);
    fireEvent.click(ktv1Btn);
    fireEvent.click(reopenedConfirm);
    expect(postCalls).toBe(1);

    // Resolve verification with 404 -> remains locked
    releaseVerify();
    await waitFor(() => {
      expect(reopenedConfirm.hasAttribute('disabled')).toBe(true);
    });
    expect(postCalls).toBe(1);
  });

  it('R3: locks after POST 404 and stays locked when the verification GET also returns 404', async () => {
    let postCalls = 0;
    const qc = createQueryClient();
    server.use(
      mswHttp.get('*/api/v1/teams/candidates', () => HttpResponse.json(CANDIDATES)),
      mswHttp.get('*/api/v1/tickets', () => HttpResponse.json({ total: 0, items: [] })),
      mswHttp.post('*/api/v1/tickets/:id/assign', () => {
        postCalls += 1;
        return HttpResponse.json({ code: 'NOT_FOUND', message: 'Not found' }, { status: 404 });
      }),
      mswHttp.get('*/api/v1/tickets/:id', () =>
        HttpResponse.json({ code: 'NOT_FOUND', message: 'Not found' }, { status: 404 }),
      ),
    );

    renderDialog({}, qc);
    fireEvent.click(await screen.findByText('KTV Miền Bắc 1'));
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Xác nhận giao việc' });
    fireEvent.click(confirm);
    await screen.findByText(coordVi.assign.staleTicketNotice);
    await waitFor(() => {
      const verify = qc.getQueryCache().find({ queryKey: ['tickets', 'getTicket'], exact: false });
      expect(verify?.state.error).toMatchObject({ status: 404 });
    });
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(postCalls).toBe(1);
  });

  it('R3: allows a new assignment after POST 422, candidates 500, close, reopen and candidates 200', async () => {
    let candidateCalls = 0;
    const bodies: unknown[] = [];
    server.use(
      mswHttp.get('*/api/v1/teams/candidates', () => {
        candidateCalls += 1;
        if (candidateCalls === 2) {
          return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Retry' }, { status: 500 });
        }
        return HttpResponse.json([candidateCalls === 1 ? CANDIDATES[0]! : CANDIDATES[1]!]);
      }),
      mswHttp.get('*/api/v1/tickets', () => HttpResponse.json({ total: 0, items: [] })),
      mswHttp.post('*/api/v1/tickets/:id/assign', async ({ request }) => {
        bodies.push(await request.json());
        if (bodies.length === 1) {
          return HttpResponse.json(
            { code: 'ASSIGNEE_NOT_ALLOWED', message: 'Engineer removed' },
            { status: 422 },
          );
        }
        return HttpResponse.json({
          ...SAMPLE_TICKET,
          status: 'ASSIGN',
          engineer_id: 12,
          engineer_name: 'KTV Miền Bắc 2',
        });
      }),
    );

    const { rerender, qc, onClose } = renderDialog();
    fireEvent.click(await screen.findByText('KTV Miền Bắc 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận giao việc' }));
    await screen.findByRole('button', { name: 'Thử lại' });
    expect(
      screen.getByRole('button', { name: 'Xác nhận giao việc' }).hasAttribute('disabled'),
    ).toBe(true);

    const dialog = (opened: boolean) => (
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={qc}>
          <AssignDialog opened={opened} onClose={onClose} ticket={opened ? SAMPLE_TICKET : null} />
        </QueryClientProvider>
      </MantineProvider>
    );
    rerender(dialog(false));
    rerender(dialog(true));
    const candidate = await screen.findByRole<HTMLButtonElement>('button', { name: /ktv\.mb2/ });
    expect(candidateCalls).toBe(3);
    expect(screen.queryByText('KTV Miền Bắc 1')).toBeNull();
    expect(candidate.disabled).toBe(false);
    fireEvent.click(candidate);
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận giao việc' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(bodies).toEqual([{ engineer_id: 11 }, { engineer_id: 12 }]);
  });

  it('R3: keeps the POST 403 lock from the ticket list to the detail page in the same session', async () => {
    const now = new Date('2026-12-14T15:00:00+07:00');
    const db = seedData(now.toISOString());
    const ticket = db.tickets.find((item) => item.id === DEMO_TICKETS.NEW_FROM_EMAIL)!;
    let postCalls = 0;
    server.use(
      mswHttp.get('*/api/v1/stations', () => HttpResponse.json([])),
      mswHttp.get('*/api/v1/customers', () => HttpResponse.json({ total: 0, items: [] })),
      mswHttp.get('*/api/v1/tickets', () =>
        HttpResponse.json({ total: 1, items: [toTicketListItem(ticket, now)] }),
      ),
      mswHttp.get(`*/api/v1/tickets/${ticket.id}`, () =>
        HttpResponse.json(toTicketDetail(db, ticket, now)),
      ),
      mswHttp.get('*/api/v1/teams/candidates', () =>
        HttpResponse.json([postCalls === 0 ? CANDIDATES[0]! : CANDIDATES[1]!]),
      ),
      mswHttp.post(`*/api/v1/tickets/${ticket.id}/assign`, () => {
        postCalls += 1;
        return HttpResponse.json({ code: 'FORBIDDEN', message: 'Forbidden' }, { status: 403 });
      }),
    );

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter initialEntries={['/ticket']}>
            <Routes>
              <Route path="/ticket" element={<TicketListPage />} />
              <Route path="/ticket/:id" element={<TicketDetailPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </MantineProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Giao việc' }));
    fireEvent.click(await screen.findByText('KTV Miền Bắc 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận giao việc' }));
    await screen.findByText(coordVi.assign.forbiddenNotice);
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    fireEvent.click(await screen.findByRole('link', { name: ticket.ticket_no }));
    expect((await screen.findByTestId('ticket-detail-header')).textContent).toContain(
      ticket.ticket_no,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Giao việc' }));

    const candidate = await screen.findByRole<HTMLButtonElement>('button', { name: /ktv\.mb2/ });
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Xác nhận giao việc' });
    expect(candidate.disabled).toBe(true);
    expect(confirm.disabled).toBe(true);
    fireEvent.click(candidate);
    fireEvent.click(confirm);
    expect(screen.getByText(coordVi.assign.forbiddenNotice)).toBeTruthy();
    expect(postCalls).toBe(1);
  });

  it('R3: limits a 403 to the rejected ticket until the session is verified again', async () => {
    server.use(
      mswHttp.get('*/api/v1/teams/candidates', () => HttpResponse.json(CANDIDATES)),
      mswHttp.get('*/api/v1/tickets', () => HttpResponse.json({ total: 0, items: [] })),
      mswHttp.post('*/api/v1/tickets/:id/assign', () =>
        HttpResponse.json({ code: 'FORBIDDEN', message: 'Forbidden' }, { status: 403 }),
      ),
    );

    const { qc, rerender, onClose } = renderDialog();
    fireEvent.click(await screen.findByText('KTV Miền Bắc 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận giao việc' }));
    await screen.findByText(coordVi.assign.forbiddenNotice);
    const dialog = (id: number) => (
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={qc}>
          <AssignDialog opened onClose={onClose} ticket={{ ...SAMPLE_TICKET, id }} />
        </QueryClientProvider>
      </MantineProvider>
    );
    const confirm = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Xác nhận giao việc' });
    rerender(dialog(SAMPLE_TICKET.id + 1));
    expect(confirm().disabled).toBe(false);
    rerender(dialog(SAMPLE_TICKET.id));
    expect(confirm().disabled).toBe(true);

    const coord = MOCK_ACCOUNTS.find((a) => a.user.username === 'dieuphoi.mb')!;
    mockUseSession.mockReturnValue({
      me: toMeDto(coord, 'csrf-test'),
      status: 'authenticated',
      roles: ['COORD'],
      getScopeGeneration: () => 0,
    });
    rerender(dialog(SAMPLE_TICKET.id));
    expect(confirm().disabled).toBe(false);
    expect(screen.queryByText(coordVi.assign.forbiddenNotice)).toBeNull();
  });

  it('R2-Bug4 (422): blocks re-selecting rejected candidate while candidate list is refetching and sends only one POST', async () => {
    let postCalls = 0;
    let candidateCalls = 0;
    let releaseCandidatesRefetch!: () => void;
    const refetchDeferred = new Promise<void>((resolve) => {
      releaseCandidatesRefetch = resolve;
    });

    server.use(
      mswHttp.get('*/api/v1/teams/candidates', async () => {
        candidateCalls += 1;
        if (candidateCalls === 1) {
          return HttpResponse.json(CANDIDATES);
        }
        await refetchDeferred;
        return HttpResponse.json([CANDIDATES[1]!]);
      }),
      mswHttp.get('*/api/v1/tickets', () => HttpResponse.json({ total: 0, items: [] })),
      mswHttp.post('*/api/v1/tickets/:id/assign', () => {
        postCalls += 1;
        return HttpResponse.json(
          { code: 'ASSIGNEE_NOT_ALLOWED', message: 'Engineer removed' },
          { status: 422 },
        );
      }),
    );

    renderDialog();
    expect(await screen.findByText('KTV Miền Bắc 1')).toBeTruthy();
    const ktv1Btn = document.querySelector<HTMLButtonElement>(
      '[data-engineer-username="ktv.mb1"]',
    )!;
    fireEvent.click(ktv1Btn);
    const confirmBtn = screen.getByRole('button', { name: 'Xác nhận giao việc' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(postCalls).toBe(1);
      expect(candidateCalls).toBeGreaterThanOrEqual(2);
    });

    // While refetch is still in flight: rejected ktv.mb1 and confirm must be disabled
    expect(ktv1Btn.disabled).toBe(true);
    expect(confirmBtn.hasAttribute('disabled')).toBe(true);
    fireEvent.click(ktv1Btn);
    fireEvent.click(confirmBtn);
    expect(postCalls).toBe(1);

    // After refetch finishes with updated list [ktv.mb2]: ktv.mb1 disappears, ktv.mb2 is selectable
    releaseCandidatesRefetch();
    await waitFor(() => {
      expect(screen.queryByText('KTV Miền Bắc 1')).toBeNull();
    });
    const ktv2Btn = document.querySelector<HTMLButtonElement>(
      '[data-engineer-username="ktv.mb2"]',
    )!;
    expect(ktv2Btn.disabled).toBe(false);
  });
});
