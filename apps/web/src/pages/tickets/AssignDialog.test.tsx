import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TeamCandidateDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import { MOCK_ACCOUNTS, toMeDto } from '../../mock/db/accounts';
import { server } from '../../mock/node';
import { vpmTheme } from '../../theme/theme';
import { AssignDialog, type AssignDialogProps } from './AssignDialog';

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
});
