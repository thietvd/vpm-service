import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import type { MeDto, StationDto, TeamCandidateDto, TeamDto, UserPreferenceDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { createTestQueryClient } from '../../../test/helpers/query';
import {
  createFakeSession,
  makeMe,
  type FakeSessionController,
} from '../../../test/helpers/session';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { buildManagementNavItems } from '../../layout/nav-items';
import { orgKeys } from '../../queries/org';
import { clearScopedWriteState } from '../../queries/scoped-write';
import { teamsKeys } from '../../queries/teams';
import teamsRoutes from '../../routes/management/teams';
import { canEnter, hasRouteAccess } from '../../routes/route-access';
import { vpmTheme } from '../../theme/theme';
import {
  TeamFormModal,
  type TeamFormModalProps,
  type TeamFormSubmitPayload,
} from './TeamFormModal';
import { TeamsPage } from './TeamsPage';

const modalSpyState: { latestProps: TeamFormModalProps | null } = { latestProps: null };

vi.mock('./TeamFormModal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./TeamFormModal')>();
  return {
    ...actual,
    TeamFormModal: function WrappedTeamFormModal(props: TeamFormModalProps) {
      modalSpyState.latestProps = props;
      return <actual.TeamFormModal {...props} />;
    },
  };
});

const STATION_A: StationDto = {
  id: 10,
  parent_id: 1,
  name: 'Trạm Con A',
  type: 'BRANCH',
  province: 'Hà Nội',
  city: 'Cầu Giấy',
  active: true,
  created_at: '2026-12-20T08:00:00+07:00',
  updated_at: '2026-12-20T08:00:00+07:00',
};

const STATION_B: StationDto = {
  id: 20,
  parent_id: 1,
  name: 'Trạm Con B',
  type: 'BRANCH',
  province: 'Hà Nội',
  city: 'Đống Đa',
  active: true,
  created_at: '2026-12-20T08:00:00+07:00',
  updated_at: '2026-12-20T08:00:00+07:00',
};

const SHARED_CANDIDATE: TeamCandidateDto = {
  id: 199,
  username: 'eng.shared',
  full_name: 'KTV Chung AB',
  roles: ['ENG'],
  team_id: null,
};

const CANDIDATES_A: TeamCandidateDto[] = [
  {
    id: 101,
    username: 'lead.a1',
    full_name: 'Trưởng Nhóm A1',
    roles: ['TEAM_LEAD'],
    team_id: null,
  },
  {
    id: 102,
    username: 'lead.a2',
    full_name: 'Trưởng Nhóm A2 (Đang phụ trách nhóm khác)',
    roles: ['TEAM_LEAD', 'ENG'],
    team_id: 901,
  },
  {
    id: 103,
    username: 'eng.a1',
    full_name: 'KTV A1',
    roles: ['ENG'],
    team_id: null,
  },
  {
    id: 104,
    username: 'eng.a2',
    full_name: 'KTV A2',
    roles: ['ENG'],
    team_id: null,
  },
  SHARED_CANDIDATE,
];

const CANDIDATES_B: TeamCandidateDto[] = [
  {
    id: 201,
    username: 'lead.b1',
    full_name: 'Trưởng Nhóm B1',
    roles: ['TEAM_LEAD'],
    team_id: null,
  },
  {
    id: 202,
    username: 'eng.b1',
    full_name: 'KTV B1',
    roles: ['ENG'],
    team_id: null,
  },
  SHARED_CANDIDATE,
];

const DEFAULT_PREF: UserPreferenceDto = {
  screen_code: 'AD-06',
  columns_json: null,
  filters_json: null,
};

function makeTeam(overrides: Partial<TeamDto> = {}): TeamDto {
  return {
    id: 501,
    station_id: STATION_A.id,
    name: 'Nhóm Bảo Trì A1',
    lead_user_id: 101,
    active: true,
    members: [
      { id: 103, full_name: 'KTV A1' },
      { id: 104, full_name: 'KTV A2' },
    ],
    created_at: '2026-12-20T08:00:00+07:00',
    updated_at: '2026-12-20T09:15:00+07:00',
    ...overrides,
  };
}

function renderTeamsPage(session: FakeSessionController, queryClient: QueryClient) {
  const Wrapper = session.createWrapper(queryClient);
  return render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Wrapper>
          <TeamsPage />
        </Wrapper>
      </MantineProvider>
    </I18nextProvider>,
  );
}

function getComboboxListbox(combobox: HTMLElement): HTMLElement {
  const listboxId = combobox.getAttribute('aria-controls');
  const listbox = listboxId ? document.getElementById(listboxId) : null;
  if (!listbox) {
    throw new Error('Expected Select listbox via aria-controls');
  }
  return listbox;
}

function findOptionInListbox(listbox: HTMLElement, optionName: string): HTMLElement | undefined {
  const options = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'));
  return options.find((el) => el.textContent?.trim() === optionName);
}

function selectMantineOption(combobox: HTMLElement, optionName: string): void {
  fireEvent.click(combobox);
  const listbox = getComboboxListbox(combobox);
  const option = findOptionInListbox(listbox, optionName);
  if (!option) {
    throw new Error(`Option "${optionName}" not found in Select listbox`);
  }
  fireEvent.click(option);
}

describe('AD-06 TeamsPage & TeamFormModal', { timeout: 15_000 }, () => {
  let media: MockMediaController | null = null;

  beforeAll(() => {
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
  });

  beforeEach(async () => {
    modalSpyState.latestProps = null;
    clearScopedWriteState();
    media = mockMediaWidth(80);
    await i18n.changeLanguage('vi');
  });

  afterEach(async () => {
    cleanup();
    media?.restore();
    media = null;
    vi.restoreAllMocks();
    clearScopedWriteState();
    await i18n.changeLanguage('vi');
  });

  it('07B-4: route /nhom-ktv requires team.manage; team.view alone has no menu link and cannot enter', () => {
    const teamRoute = teamsRoutes.find((r) => r.path === '/nhom-ktv');
    expect(teamRoute).toBeDefined();
    expect(teamRoute?.access).toEqual({ permission: 'team.manage' });
    expect(teamRoute?.titleKey).toBe('nav:teams');
    expect(teamRoute?.nav?.order).toBe(55);

    const viewOnlyMe = makeMe({ roles: ['TEAM_LEAD'], permissions: ['team.view'] });
    const manageMe = makeMe({ roles: ['COORD'], permissions: ['team.view', 'team.manage'] });
    const noPermMe = makeMe({ roles: ['ENG'], permissions: [] });

    expect(canEnter('/nhom-ktv', viewOnlyMe, teamsRoutes)).toBe(false);
    expect(canEnter('/nhom-ktv', noPermMe, teamsRoutes)).toBe(false);
    expect(canEnter('/nhom-ktv', manageMe, teamsRoutes)).toBe(true);

    const allNavItems = buildManagementNavItems(teamsRoutes);
    const navForViewOnly = allNavItems.filter((item) => hasRouteAccess(viewOnlyMe, item.access));
    expect(navForViewOnly.some((item) => item.path === '/nhom-ktv')).toBe(false);

    const navForManage = allNavItems.filter((item) => hasRouteAccess(manageMe, item.access));
    expect(navForManage.some((item) => item.path === '/nhom-ktv')).toBe(true);
  });

  it('07B-1 & 07B-2: COORD changes only lead to another team lead without calling /users and preserves full member_ids; removing all members sends member_ids: []', async () => {
    const team = makeTeam({
      id: 501,
      station_id: STATION_A.id,
      lead_user_id: 101,
      members: [
        { id: 103, full_name: 'KTV A1' },
        { id: 104, full_name: 'KTV A2' },
      ],
    });
    let currentTeams: TeamDto[] = [team];
    const putBodies: Array<Record<string, unknown>> = [];
    const requestedPaths: string[] = [];

    vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
      requestedPaths.push(`${method} ${reqPath}`);
      if (method === 'GET' && reqPath === '/me/preferences') {
        return Promise.resolve(DEFAULT_PREF);
      }
      if (method === 'GET' && reqPath === '/stations') {
        return Promise.resolve([STATION_A, STATION_B]);
      }
      if (method === 'GET' && reqPath === '/teams') {
        return Promise.resolve(currentTeams);
      }
      if (method === 'GET' && reqPath === '/teams/candidates') {
        return Promise.resolve(CANDIDATES_A);
      }
      if (method === 'PUT' && reqPath === '/teams/501') {
        const body = opts?.body as Record<string, unknown>;
        putBodies.push(body);
        const memberIds = body['member_ids'] as number[];
        const updated: TeamDto = {
          ...team,
          name: body['name'] as string,
          lead_user_id: body['lead_user_id'] as number,
          active: body['active'] as boolean,
          members: CANDIDATES_A.filter((c) => memberIds.includes(c.id)).map((c) => ({
            id: c.id,
            full_name: c.full_name,
          })),
          updated_at: '2026-12-20T10:00:00+07:00',
        };
        currentTeams = [updated];
        return Promise.resolve(updated);
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
    });

    const coordMe = makeMe({
      id: 3,
      roles: ['COORD'],
      permissions: ['team.view', 'team.manage'],
      stations: { all: false, ids: [STATION_A.id, STATION_B.id] },
    });
    const session = createFakeSession({ me: coordMe });
    const qc = createTestQueryClient();

    renderTeamsPage(session, qc);

    await waitFor(() => {
      expect(screen.getByTestId('team-row-501')).toBeTruthy();
    });

    // Open Edit modal
    fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm Bảo Trì A1' }));
    const dialog = await screen.findByRole('dialog');

    // Wait for candidates to load
    await waitFor(() => {
      expect(within(dialog).getByLabelText('KTV A1')).toBeTruthy();
    });

    // Lead dropdown must include TEAM_LEAD already in another team (team_id=901) and exclude non-TEAM_LEAD
    const leadInput = within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ });
    fireEvent.click(leadInput);
    const leadListbox = getComboboxListbox(leadInput);
    const secondLeadOpt = findOptionInListbox(
      leadListbox,
      'Trưởng Nhóm A2 (Đang phụ trách nhóm khác)',
    );
    expect(secondLeadOpt).toBeTruthy();
    // ENG-only candidates must NOT be selectable as lead options
    expect(findOptionInListbox(leadListbox, 'KTV A1')).toBeUndefined();
    expect(findOptionInListbox(leadListbox, 'KTV A2')).toBeUndefined();

    // Select the second TEAM_LEAD (id=102, team_id=901) without touching members
    fireEvent.click(secondLeadOpt!);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

    await waitFor(() => {
      expect(putBodies.length).toBe(1);
    });
    expect(putBodies[0]?.['lead_user_id']).toBe(102);
    expectExactIdSet(
      putBodies[0]?.['member_ids'] as number[],
      [103, 104],
      'Changing only lead must preserve all existing member_ids',
    );
    expectSafe(!requestedPaths.some((p) => p.includes('/users')), 'AD-06 must never call /users');

    // Wait for reload to finish and modal to close, then edit again and remove ALL members
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm Bảo Trì A1' }));
    const dialog2 = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog2).getByRole('button', { name: 'Xóa lựa chọn' })).toBeTruthy();
    });
    fireEvent.click(within(dialog2).getByRole('button', { name: 'Xóa lựa chọn' }));
    fireEvent.click(within(dialog2).getByRole('button', { name: 'Lưu' }));

    await waitFor(() => {
      expect(putBodies.length).toBe(2);
    });
    expect(putBodies[1]?.['member_ids']).toEqual([]);
  });

  it('07B-3 & 07B-S1 & A6/A11: switching A -> B clears both lead and shared member immediately; late GET A does not overwrite B; A -> B -> A does not restore old selections and rejects stale station A callback', async () => {
    const getA1 = createDeferred<TeamCandidateDto[]>();
    const lateA = createDeferred<TeamCandidateDto[]>();
    const getB = createDeferred<TeamCandidateDto[]>();
    let aCalls = 0;
    const postBodies: Array<Record<string, unknown>> = [];
    const putBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
      if (method === 'GET' && reqPath === '/me/preferences') {
        return Promise.resolve(DEFAULT_PREF);
      }
      if (method === 'GET' && reqPath === '/stations') {
        return Promise.resolve([STATION_A, STATION_B]);
      }
      if (method === 'GET' && reqPath === '/teams') {
        return Promise.resolve([]);
      }
      if (method === 'GET' && reqPath === '/teams/candidates') {
        const sid = opts?.query?.['station_id'];
        if (sid === STATION_A.id) {
          aCalls += 1;
          if (aCalls === 1) {
            return getA1.promise;
          }
          if (aCalls === 2) {
            return lateA.promise;
          }
          return Promise.resolve(CANDIDATES_A);
        }
        if (sid === STATION_B.id) {
          return getB.promise;
        }
      }
      if (method === 'POST' && reqPath === '/teams') {
        const body = opts?.body as Record<string, unknown>;
        postBodies.push(body);
        return Promise.resolve(
          makeTeam({
            id: 601,
            station_id: body['station_id'] as number,
            name: body['name'] as string,
            lead_user_id: body['lead_user_id'] as number,
            members: [],
          }),
        );
      }
      if (method === 'PUT' && reqPath === '/teams/601') {
        const body = opts?.body as Record<string, unknown>;
        putBodies.push(body);
        return Promise.resolve(makeTeam({ id: 601 }));
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
    });

    const session = createFakeSession({
      me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
    });
    const qc = createTestQueryClient();
    renderTeamsPage(session, qc);

    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' }).disabled).toBe(
        false,
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Tạo nhóm' }));
    const dialog = await screen.findByRole('dialog');

    // Fill name & select station A (stationSelectionSeq becomes 1)
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Tên nhóm/ }), {
      target: { value: 'Nhóm Đổi Trạm' },
    });
    selectMantineOption(
      within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
      'Trạm Con A',
    );

    // Resolve first GET A
    act(() => {
      getA1.resolve(CANDIDATES_A);
    });
    await waitFor(() => {
      expect(within(dialog).getByLabelText('KTV A1')).toBeTruthy();
      expect(within(dialog).getByLabelText('KTV Chung AB')).toBeTruthy();
    });

    // Capture create callback & openSeq while on Station A (stationSelectionSeq = 1)
    const capturedOnSubmitAtA = modalSpyState.latestProps!.onSubmit;
    const openSeq = modalSpyState.latestProps!.target!.openSeq;

    // Pick lead A1, KTV A1, AND shared member KTV Chung AB (present in BOTH Station A & B)
    selectMantineOption(
      within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
      'Trưởng Nhóm A1',
    );
    fireEvent.click(within(dialog).getByLabelText('KTV A1'));
    fireEvent.click(within(dialog).getByLabelText('KTV Chung AB'));
    expect(within(dialog).getByLabelText<HTMLInputElement>('KTV A1').checked).toBe(true);
    expect(within(dialog).getByLabelText<HTMLInputElement>('KTV Chung AB').checked).toBe(true);

    // Trigger a refetch of station A candidates so GET A#2 is in-flight
    void qc.invalidateQueries({
      queryKey: orgKeys.listCandidates(3, { station_id: STATION_A.id }),
    });
    await waitFor(() => {
      expect(aCalls).toBe(2);
    });

    // Switch station to B BEFORE GET A#2 and BEFORE GET B resolve (stationSelectionSeq becomes 2)
    selectMantineOption(
      within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
      'Trạm Con B',
    );

    // Immediately: A's candidates, lead, and members are cleared BEFORE B resolves!
    expect(within(dialog).queryByLabelText('KTV A1')).toBeNull();
    expect(within(dialog).queryByLabelText('KTV Chung AB')).toBeNull();
    expect(
      within(dialog).getByRole<HTMLInputElement>('combobox', { name: /Trưởng nhóm/ }).value,
    ).toBe('');
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
      true,
    );
    expect(postBodies.length).toBe(0);

    // Resolve GET B first
    act(() => {
      getB.resolve(CANDIDATES_B);
    });
    await waitFor(() => {
      expect(within(dialog).getByLabelText('KTV B1')).toBeTruthy();
      expect(within(dialog).getByLabelText('KTV Chung AB')).toBeTruthy();
    });

    // Shared candidate KTV Chung AB MUST be unchecked (isolates memberIds clearing from lead clearing!)
    expect(within(dialog).getByLabelText<HTMLInputElement>('KTV Chung AB').checked).toBe(false);

    // Resolve late GET A#2 AFTER GET B and wait for query A to actually settle in cache!
    const prevUpdatedAtA =
      qc.getQueryState(orgKeys.listCandidates(3, { station_id: STATION_A.id }))?.dataUpdatedAt ?? 0;
    act(() => {
      lateA.resolve(CANDIDATES_A);
    });
    await waitFor(() => {
      const stateA = qc.getQueryState(orgKeys.listCandidates(3, { station_id: STATION_A.id }));
      expect(stateA?.fetchStatus).toBe('idle');
      expect((stateA?.dataUpdatedAt ?? 0) >= prevUpdatedAtA).toBe(true);
    });

    // Station B candidates & unchecked shared candidate must remain untouched
    expect(within(dialog).queryByLabelText('KTV A1')).toBeNull();
    expect(within(dialog).getByLabelText('KTV B1')).toBeTruthy();
    expect(within(dialog).getByLabelText<HTMLInputElement>('KTV Chung AB').checked).toBe(false);

    // Stale callback captured from Station A (stationSelectionSeq = 1) while on Station B MUST send 0 POST
    await act(async () => {
      await capturedOnSubmitAtA({
        kind: 'create',
        openSeq,
        stationSelectionSeq: 1,
        input: {
          station_id: STATION_A.id,
          name: 'Nhóm Cũ A',
          lead_user_id: 101,
          active: true,
        },
        memberIds: [103],
      });
    });
    expect(postBodies.length).toBe(0);

    // Switch back B -> A (stationSelectionSeq becomes 3): cached A MUST NOT restore old lead/members,
    // and stale callback from visit #1 (stationSelectionSeq = 1) MUST STILL be rejected!
    selectMantineOption(
      within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
      'Trạm Con A',
    );
    await waitFor(() => {
      expect(within(dialog).getByLabelText('KTV A1')).toBeTruthy();
    });
    expect(
      within(dialog).getByRole<HTMLInputElement>('combobox', { name: /Trưởng nhóm/ }).value,
    ).toBe('');
    expect(within(dialog).getByLabelText<HTMLInputElement>('KTV A1').checked).toBe(false);
    expect(within(dialog).getByLabelText<HTMLInputElement>('KTV Chung AB').checked).toBe(false);

    await act(async () => {
      await capturedOnSubmitAtA({
        kind: 'create',
        openSeq,
        stationSelectionSeq: 1,
        input: {
          station_id: STATION_A.id,
          name: 'Nhóm Cũ A',
          lead_user_id: 101,
          active: true,
        },
        memberIds: [103],
      });
    });
    expect(postBodies.length).toBe(0);

    // Switch back to B, select lead B1 only, submit -> POST station B with lead B1, 0 PUT for stale shared member
    selectMantineOption(
      within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
      'Trạm Con B',
    );
    await waitFor(() => {
      expect(within(dialog).getByLabelText('KTV B1')).toBeTruthy();
    });
    const leadBoxB = within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ });
    fireEvent.click(leadBoxB);
    const leadListB = getComboboxListbox(leadBoxB);
    const leadB1Opt = findOptionInListbox(leadListB, 'Trưởng Nhóm B1');
    expect(leadB1Opt).toBeTruthy();
    expect(findOptionInListbox(leadListB, 'Trưởng Nhóm A1')).toBeUndefined();
    fireEvent.click(leadB1Opt!);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    await waitFor(() => {
      expect(postBodies.length).toBe(1);
    });
    expect(postBodies[0]?.['lead_user_id']).not.toBe(101);
    expect(postBodies[0]).toMatchObject({
      station_id: STATION_B.id,
      lead_user_id: 201,
    });
    expect(putBodies.length).toBe(0);
  });

  it('07B-6 & 07B-7 & A13: translates 422 TEAM_LEAD_NOT_ELIGIBLE, TEAM_LEAD_OUT_OF_SCOPE (lead field), TEAM_MEMBER_OUT_OF_SCOPE (members section), and 409 CONFLICT (general alert) in vi/en without exposing details ids', async () => {
    const errorCases: Array<{
      error: ApiRequestError;
      placement: 'lead_field' | 'members_section' | 'general_alert';
      viText: string;
      enText: string;
      forbiddenLeak: string;
    }> = [
      {
        error: new ApiRequestError(422, 'TEAM_LEAD_NOT_ELIGIBLE', 'raw ineligible 9991'),
        placement: 'lead_field',
        viText: 'Người được chọn không đủ điều kiện làm trưởng nhóm.',
        enText: 'The selected user is not eligible to be a team lead.',
        forbiddenLeak: '9991',
      },
      {
        error: new ApiRequestError(422, 'TEAM_LEAD_OUT_OF_SCOPE', 'raw lead scope 9992'),
        placement: 'lead_field',
        viText: 'Trưởng nhóm được chọn nằm ngoài phạm vi trạm của nhóm.',
        enText: "The selected team lead is outside the team's station scope.",
        forbiddenLeak: '9992',
      },
      {
        error: new ApiRequestError(422, 'TEAM_MEMBER_OUT_OF_SCOPE', 'raw member scope', {
          user_ids: [8881, 8882],
        }),
        placement: 'members_section',
        viText: 'Thành viên được chọn nằm ngoài phạm vi trạm của nhóm.',
        enText: "The selected member is outside the team's station scope.",
        forbiddenLeak: '8881',
      },
      {
        error: new ApiRequestError(409, 'CONFLICT', 'raw conflict', {
          user_id: 7771,
        }),
        placement: 'general_alert',
        viText: 'Thao tác không phù hợp với trạng thái hiện tại.',
        enText: 'This action conflicts with the current state.',
        forbiddenLeak: '7771',
      },
    ];

    vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
      if (method === 'GET' && reqPath === '/teams/candidates') {
        return Promise.resolve(CANDIDATES_A);
      }
      return Promise.resolve([]);
    });

    const assertErrorPlacement = (
      dialog: HTMLElement,
      placement: 'lead_field' | 'members_section' | 'general_alert',
      expectedText: string,
      forbiddenLeak: string,
    ) => {
      const leadInput = within(dialog).getByRole('combobox', { name: /Trưởng nhóm|Team lead/ });
      const leadWrapper = leadInput.closest('.mantine-InputWrapper-root');
      const alerts = within(dialog).queryAllByRole('alert');
      const formStack = dialog.querySelector('form > div');

      if (placement === 'lead_field') {
        expectSafe(
          (leadWrapper?.textContent ?? '').includes(expectedText),
          '422 lead error must be attached to the Team Lead field wrapper',
        );
        expectSafe(
          !alerts.some((a) => (a.textContent ?? '').includes(expectedText)),
          '422 lead error must NOT render inside a general alert banner',
        );
      } else if (placement === 'members_section') {
        expectSafe(
          !(leadWrapper?.textContent ?? '').includes(expectedText),
          '422 member error must NOT be attached to the Team Lead field',
        );
        // Must NOT be the first child (top FormModalShell generalError alert)
        const firstChild = formStack?.firstElementChild;
        expectSafe(
          !(firstChild?.textContent ?? '').includes(expectedText),
          '422 member error must render inside members section, not top general alert',
        );
        expect(within(dialog).getByText(expectedText)).toBeTruthy();
      } else {
        // 409 CONFLICT -> top generalError alert inside FormModalShell, NOT on lead field
        const firstChild = formStack?.firstElementChild;
        expectSafe(
          firstChild?.getAttribute('role') === 'alert' &&
            (firstChild.textContent ?? '').includes(expectedText),
          '409 CONFLICT must render in top general alert banner',
        );
        expectSafe(
          !(leadWrapper?.textContent ?? '').includes(expectedText),
          '409 CONFLICT must NOT be attached to the Team Lead field',
        );
      }
      expectSafe(
        !(dialog.textContent ?? '').includes(forbiddenLeak),
        'Error display must never leak ids from details or raw message',
      );
    };

    for (const c of errorCases) {
      await i18n.changeLanguage('vi');
      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      const Wrapper = session.createWrapper(qc);
      const { rerender, unmount } = render(
        <I18nextProvider i18n={i18n}>
          <MantineProvider env="test" theme={vpmTheme}>
            <Wrapper>
              <TeamFormModal
                opened
                target={{
                  kind: 'edit',
                  teamId: makeTeam().id,
                  openSeq: 1,
                  listQueryKey: teamsKeys.listTeams(3),
                }}
                stations={[STATION_A]}
                canManageTeams
                sessionReady
                userId={3}
                isSubmitting={false}
                syncPhase="idle"
                submitError={c.error}
                partialCreatedTeam={null}
                settledTeam={makeTeam()}
                onClose={() => {}}
                onSubmit={() => {}}
              />
            </Wrapper>
          </MantineProvider>
        </I18nextProvider>,
      );

      const dialog = await screen.findByRole('dialog');
      assertErrorPlacement(dialog, c.placement, c.viText, c.forbiddenLeak);

      await act(async () => {
        await i18n.changeLanguage('en');
      });
      rerender(
        <I18nextProvider i18n={i18n}>
          <MantineProvider env="test" theme={vpmTheme}>
            <Wrapper>
              <TeamFormModal
                opened
                target={{
                  kind: 'edit',
                  teamId: makeTeam().id,
                  openSeq: 1,
                  listQueryKey: teamsKeys.listTeams(3),
                }}
                stations={[STATION_A]}
                canManageTeams
                sessionReady
                userId={3}
                isSubmitting={false}
                syncPhase="idle"
                submitError={c.error}
                partialCreatedTeam={null}
                settledTeam={makeTeam()}
                onClose={() => {}}
                onSubmit={() => {}}
              />
            </Wrapper>
          </MantineProvider>
        </I18nextProvider>,
      );
      assertErrorPlacement(dialog, c.placement, c.enText, c.forbiddenLeak);
      unmount();
    }
  });

  it('07B-8 & 07B-S2: blocks PUT when members list is missing/fetching/errored/invalidated; background GET does not overwrite draft; stale callback for team A rejected when team B is open', async () => {
    const teamA = makeTeam({
      id: 501,
      name: 'Nhóm A',
      lead_user_id: 101,
      members: [{ id: 103, full_name: 'KTV A1' }],
    });
    const teamB = makeTeam({
      id: 502,
      name: 'Nhóm B',
      lead_user_id: 102,
      members: [{ id: 104, full_name: 'KTV A2' }],
    });

    const teamsDeferred = createDeferred<TeamDto[]>();
    let teamsFetchCount = 0;
    let putCount = 0;

    vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
      if (method === 'GET' && reqPath === '/me/preferences') {
        return Promise.resolve(DEFAULT_PREF);
      }
      if (method === 'GET' && reqPath === '/stations') {
        return Promise.resolve([STATION_A]);
      }
      if (method === 'GET' && reqPath === '/teams') {
        teamsFetchCount += 1;
        if (teamsFetchCount === 1) {
          return Promise.resolve([teamA, teamB]);
        }
        return teamsDeferred.promise;
      }
      if (method === 'GET' && reqPath === '/teams/candidates') {
        return Promise.resolve(CANDIDATES_A);
      }
      if (method === 'PUT') {
        putCount += 1;
        return Promise.resolve(teamA);
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
    });

    const session = createFakeSession({
      me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
    });
    const qc = createTestQueryClient();
    const pageRender = renderTeamsPage(session, qc);

    await waitFor(() => {
      expect(screen.getByTestId('team-row-501')).toBeTruthy();
    });

    // Open Edit for team A
    fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm A' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByLabelText('KTV A1')).toBeTruthy();
    });

    // Modify draft name
    const nameInput = within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/);
    fireEvent.change(nameInput, { target: { value: 'Bản Nháp Mới' } });
    expect(nameInput.value).toBe('Bản Nháp Mới');

    // Trigger background GET /teams -> while fetching, Save MUST be disabled (0 PUT)
    act(() => {
      void qc.invalidateQueries({ queryKey: teamsKeys.listTeams(3) });
    });
    await waitFor(() => {
      expect(teamsFetchCount).toBe(2);
    });
    const saveBtn = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
    expect(saveBtn.disabled).toBe(true);
    fireEvent.submit(dialog.querySelector('form')!);
    expect(putCount).toBe(0);

    // Resolve background GET with DIFFERENT server name -> must NOT overwrite user's draft!
    act(() => {
      teamsDeferred.resolve([{ ...teamA, name: 'Tên Từ Server Nền' }, teamB]);
    });
    await waitFor(() => {
      expect(saveBtn.disabled).toBe(false);
    });
    expect(nameInput.value).toBe('Bản Nháp Mới');

    // Corrupt cache so team A has missing members (undefined) -> Save locked, 0 PUT
    act(() => {
      qc.setQueryData(teamsKeys.listTeams(3), [
        { ...teamA, members: undefined as unknown as TeamDto['members'] },
        teamB,
      ]);
    });
    await waitFor(() => {
      expect(saveBtn.disabled).toBe(true);
    });
    fireEvent.submit(dialog.querySelector('form')!);
    expect(putCount).toBe(0);

    // Test TeamFormModal directly: stale callback for team A rejected if openSeq / team id mismatches
    pageRender.unmount();
    const capturedPayloads: TeamFormSubmitPayload[] = [];
    const onSubmitSpy = vi.fn((p: TeamFormSubmitPayload) => {
      capturedPayloads.push(p);
    });
    const qcDirect = createTestQueryClient();
    const Wrapper = session.createWrapper(qcDirect);
    const { rerender, unmount } = render(
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <TeamFormModal
              opened
              target={{
                kind: 'edit',
                teamId: teamA.id,
                openSeq: 1,
                listQueryKey: teamsKeys.listTeams(3),
              }}
              stations={[STATION_A]}
              canManageTeams
              sessionReady
              userId={3}
              isSubmitting={false}
              syncPhase="idle"
              submitError={null}
              partialCreatedTeam={null}
              settledTeam={undefined}
              onClose={() => {}}
              onSubmit={onSubmitSpy}
            />
          </Wrapper>
        </MantineProvider>
      </I18nextProvider>,
    );
    // When editTeamSettled is false, submitting form sends 0 callbacks
    const directDialog1 = await screen.findByRole('dialog');
    fireEvent.submit(directDialog1.querySelector('form')!);
    expect(onSubmitSpy).toHaveBeenCalledTimes(0);

    // Switch modal to team B (openSeq=2, settled=true) -> submit emits team B id & openSeq=2
    rerender(
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <TeamFormModal
              opened
              target={{
                kind: 'edit',
                teamId: teamB.id,
                openSeq: 2,
                listQueryKey: teamsKeys.listTeams(3),
              }}
              stations={[STATION_A]}
              canManageTeams
              sessionReady
              userId={3}
              isSubmitting={false}
              syncPhase="idle"
              submitError={null}
              partialCreatedTeam={null}
              settledTeam={teamB}
              onClose={() => {}}
              onSubmit={onSubmitSpy}
            />
          </Wrapper>
        </MantineProvider>
      </I18nextProvider>,
    );
    await waitFor(() => {
      const d = screen.getByRole('dialog');
      const btn = within(d).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
      expect(btn.disabled).toBe(false);
    });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
    expect(capturedPayloads.length).toBe(1);
    expect(capturedPayloads[0]).toMatchObject({ kind: 'edit', id: teamB.id, openSeq: 2 });
    unmount();
  });

  it('07B-8 & 07B-S3 & KC-12 (UI): POST succeeds then PUT fails keeps created team id, shows partial notice, and next Save sends ONLY PUT (0 second POST)', async () => {
    const createdEmpty = makeTeam({
      id: 777,
      station_id: STATION_A.id,
      name: 'Nhóm 2 Bước',
      lead_user_id: 101,
      active: true,
      members: [],
    });
    const updatedAfterRetry = makeTeam({
      id: 777,
      station_id: STATION_A.id,
      name: 'Nhóm 2 Bước',
      lead_user_id: 101,
      active: true,
      members: [{ id: 104, full_name: 'KTV A2' }],
    });

    let postCalls = 0;
    let putCalls = 0;
    let teamsList: TeamDto[] = [];
    const reloadAfterPartialData = createDeferred<TeamDto[]>();
    let teamsGetCalls = 0;

    vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
      if (method === 'GET' && reqPath === '/me/preferences') {
        return Promise.resolve(DEFAULT_PREF);
      }
      if (method === 'GET' && reqPath === '/stations') {
        return Promise.resolve([STATION_A]);
      }
      if (method === 'GET' && reqPath === '/teams') {
        teamsGetCalls += 1;
        if (teamsGetCalls === 2) {
          return reloadAfterPartialData.promise;
        }
        return Promise.resolve(teamsList);
      }
      if (method === 'GET' && reqPath === '/teams/candidates') {
        return Promise.resolve(CANDIDATES_A);
      }
      if (method === 'POST' && reqPath === '/teams') {
        postCalls += 1;
        teamsList = [createdEmpty];
        return Promise.resolve(createdEmpty);
      }
      if (method === 'PUT' && reqPath === '/teams/777') {
        putCalls += 1;
        if (putCalls === 1) {
          return Promise.reject(
            new ApiRequestError(409, 'CONFLICT', 'member conflict', { user_id: 103 }),
          );
        }
        teamsList = [updatedAfterRetry];
        return Promise.resolve(updatedAfterRetry);
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
    });

    const session = createFakeSession({
      me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
    });
    const qc = createTestQueryClient();
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
    renderTeamsPage(session, qc);

    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' }).disabled).toBe(
        false,
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Tạo nhóm' }));
    const dialog = await screen.findByRole('dialog');

    selectMantineOption(
      within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
      'Trạm Con A',
    );
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Tên nhóm/ }), {
      target: { value: 'Nhóm 2 Bước' },
    });

    await waitFor(() => {
      expect(within(dialog).getByLabelText('KTV A1')).toBeTruthy();
    });
    selectMantineOption(
      within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
      'Trưởng Nhóm A1',
    );
    fireEvent.click(within(dialog).getByLabelText('KTV A1'));
    fireEvent.click(within(dialog).getByLabelText('KTV A2'));

    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

    // A10: Wait ONLY for submission to finish (Lưu label returns) — never block on reload deferred!
    await waitFor(() => {
      expect(postCalls).toBe(1);
      expect(putCalls).toBe(1);
      expect(within(dialog).getByRole('button', { name: 'Lưu' })).toBeTruthy();
    });

    // Assert partial-create notice, 409 error, AND K7 invalidation + GET reload immediately
    expect(
      within(dialog).queryByText(
        'Đã tạo nhóm "Nhóm 2 Bước", nhưng chưa thêm được thành viên. Vui lòng kiểm tra lỗi và lưu lại để cập nhật thành viên.',
      ),
    ).not.toBeNull();
    expect(
      within(dialog).queryByText('Thao tác không phù hợp với trạng thái hiện tại.'),
    ).not.toBeNull();
    expect(invalidateSpy).toHaveBeenCalledTimes(5);
    expect(teamsGetCalls).toBe(2);

    // Complete reload after partial create so awaiting_reload clears to idle
    act(() => {
      reloadAfterPartialData.resolve([createdEmpty]);
    });
    await waitFor(() => {
      expect(screen.getByTestId('team-row-777')).toBeTruthy();
    });

    // Uncheck conflicting KTV A1, keep KTV A2, and click Save again -> MUST ONLY SEND PUT /teams/777 (0 second POST!)
    fireEvent.click(within(dialog).getByLabelText('KTV A1'));
    await waitFor(() => {
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        false,
      );
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

    await waitFor(() => {
      expect(putCalls).toBe(2);
    });
    expect(postCalls).toBe(1);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('07B-8 & 07B-S4 (UI): awaiting_reload error allows GET-only retry; session_refresh_failed allows retrySession without re-writing', async () => {
    const meId = 3;
    let postCalls = 0;
    let teamsGetCalls = 0;
    let meRefreshCalls = 0;
    const savedTeam = makeTeam({
      id: 808,
      name: 'Nhóm Của Tôi',
      lead_user_id: meId,
      members: [],
    });
    const reloadAfterRetryStarted = createDeferred<void>();
    const reloadAfterRetryDeferred = createDeferred<TeamDto[]>();

    vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
      if (method === 'GET' && reqPath === '/me/preferences') {
        return Promise.resolve(DEFAULT_PREF);
      }
      if (method === 'GET' && reqPath === '/stations') {
        return Promise.resolve([STATION_A]);
      }
      if (method === 'GET' && reqPath === '/teams') {
        teamsGetCalls += 1;
        if (teamsGetCalls === 1) {
          return Promise.resolve([]);
        }
        if (teamsGetCalls === 2) {
          return Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'reload failed'));
        }
        reloadAfterRetryStarted.resolve();
        return reloadAfterRetryDeferred.promise;
      }
      if (method === 'GET' && reqPath === '/teams/candidates') {
        return Promise.resolve([
          {
            id: meId,
            username: 'me.lead',
            full_name: 'Chính Tôi',
            roles: ['TEAM_LEAD'],
            team_id: null,
          },
        ]);
      }
      if (method === 'POST' && reqPath === '/teams') {
        postCalls += 1;
        return Promise.resolve(savedTeam);
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
    });

    const session = createFakeSession({
      me: makeMe({ id: meId, permissions: ['team.view', 'team.manage'] }),
      refreshSession: (): Promise<MeDto | null> => {
        meRefreshCalls += 1;
        if (meRefreshCalls === 1) {
          return Promise.reject(new ApiRequestError(503, 'NETWORK', 'offline'));
        }
        return Promise.resolve(makeMe({ id: meId, permissions: ['team.view', 'team.manage'] }));
      },
    });
    const qc = createTestQueryClient();
    renderTeamsPage(session, qc);

    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' }).disabled).toBe(
        false,
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Tạo nhóm' }));
    const dialog = await screen.findByRole('dialog');
    selectMantineOption(
      within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
      'Trạm Con A',
    );
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Tên nhóm/ }), {
      target: { value: 'Nhóm Của Tôi' },
    });
    await waitFor(() => {
      expect(within(dialog).getByLabelText('Chính Tôi')).toBeTruthy();
    });
    selectMantineOption(within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }), 'Chính Tôi');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

    // Step 1: session_refresh_failed banner appears
    await waitFor(() => {
      expect(
        screen.getByText('Đã lưu nhóm "Nhóm Của Tôi", nhưng chưa cập nhật được phiên làm việc.'),
      ).toBeTruthy();
    });
    expect(postCalls).toBe(1);
    expect(meRefreshCalls).toBe(1);

    // Step 2: Click "Thử lại cập nhật phiên" -> calls refreshSession (0 write re-send), then GET #2 fails!
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại cập nhật phiên' }));
    await waitFor(() => {
      expect(
        screen.getByText('Đã lưu nhóm "Nhóm Của Tôi", nhưng chưa tải lại được danh sách nhóm.'),
      ).toBeTruthy();
    });
    expect(postCalls).toBe(1);
    expect(meRefreshCalls).toBe(2);
    expect(teamsGetCalls).toBe(2);

    // Step 3: Click reload retry -> triggers GET #3 (still 0 extra POST)
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    await reloadAfterRetryStarted.promise;
    act(() => {
      reloadAfterRetryDeferred.resolve([savedTeam]);
    });

    await waitFor(() => {
      expect(screen.getByTestId('team-row-808')).toBeTruthy();
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' }).disabled).toBe(
        false,
      );
    });
    expect(postCalls).toBe(1);
    expect(teamsGetCalls).toBe(3);
  });

  it('lead display uses member full_name first, cached candidates when filtering by single station, else em-dash without extra API calls', async () => {
    const teamWithLeadInMembers = makeTeam({
      id: 901,
      station_id: STATION_A.id,
      name: 'Nhóm Trưởng Trong Thành Viên',
      lead_user_id: 101,
      members: [{ id: 101, full_name: 'Trưởng Nhóm A1' }],
    });
    const teamWithExternalLead = makeTeam({
      id: 902,
      station_id: STATION_A.id,
      name: 'Nhóm Trưởng Ngoài Danh Sách TV',
      lead_user_id: 102,
      members: [],
    });

    let candidatesCalls = 0;
    vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
      if (method === 'GET' && reqPath === '/me/preferences') {
        return Promise.resolve(DEFAULT_PREF);
      }
      if (method === 'GET' && reqPath === '/stations') {
        return Promise.resolve([STATION_A]);
      }
      if (method === 'GET' && reqPath === '/teams') {
        return Promise.resolve([teamWithLeadInMembers, teamWithExternalLead]);
      }
      if (method === 'GET' && reqPath === '/teams/candidates') {
        candidatesCalls += 1;
        return Promise.resolve(CANDIDATES_A);
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
    });

    const session = createFakeSession({
      me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
    });
    const qc = createTestQueryClient();
    renderTeamsPage(session, qc);

    await waitFor(() => {
      expect(screen.getByTestId('team-row-901')).toBeTruthy();
      expect(screen.getByTestId('team-row-902')).toBeTruthy();
    });

    // Zero GET /teams/candidates calls just to render lead names
    expect(candidatesCalls).toBe(0);
    // Row 901 shows lead from members
    expect(within(screen.getByTestId('team-row-901')).getByText('Trưởng Nhóm A1')).toBeTruthy();
    // Row 902 shows em-dash (NEVER #102)
    expect(within(screen.getByTestId('team-row-902')).getByText('—')).toBeTruthy();
    expectSafe(
      !(screen.getByTestId('team-row-902').textContent ?? '').includes('#102'),
      'Lead column must never render raw #<id>',
    );

    // Seed cached candidates for STATION_A and filter by STATION_A -> row 902 resolves from cached candidates with 0 extra API calls
    act(() => {
      qc.setQueryData(orgKeys.listCandidates(3, { station_id: STATION_A.id }), CANDIDATES_A);
    });
    selectMantineOption(screen.getByRole('combobox', { name: 'Lọc theo trạm' }), 'Trạm Con A');

    await waitFor(() => {
      expect(
        within(screen.getByTestId('team-row-902')).getByText(
          'Trưởng Nhóm A2 (Đang phụ trách nhóm khác)',
        ),
      ).toBeTruthy();
    });
    expect(candidatesCalls).toBe(0);
  });

  it('07B-4 (UI): rendering TeamsPage and TeamFormModal with team.view-only user hides manage controls and sends 0 GET /teams/candidates', async () => {
    let candidatesCalls = 0;
    let teamsCalls = 0;
    vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
      if (method === 'GET' && reqPath === '/me/preferences') {
        return Promise.resolve(DEFAULT_PREF);
      }
      if (method === 'GET' && reqPath === '/stations') {
        return Promise.resolve([STATION_A]);
      }
      if (method === 'GET' && reqPath === '/teams') {
        teamsCalls += 1;
        return Promise.resolve([makeTeam()]);
      }
      if (method === 'GET' && reqPath === '/teams/candidates') {
        candidatesCalls += 1;
        return Promise.resolve(CANDIDATES_A);
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
    });

    const viewOnlySession = createFakeSession({
      me: makeMe({ id: 12, roles: ['TEAM_LEAD'], permissions: ['team.view'] }),
    });
    const qc = createTestQueryClient();
    const { unmount } = renderTeamsPage(viewOnlySession, qc);

    // TeamsPage itself requires team.manage (sessionReady=false for team.view only): 0 manage buttons, 0 GET /teams/candidates
    expect(screen.queryByRole('button', { name: 'Tạo nhóm' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Sửa nhóm/ })).toBeNull();
    expect(candidatesCalls).toBe(0);
    expect(teamsCalls).toBe(0);
    unmount();

    // Even if TeamFormModal is mounted with canManageTeams=false, it must fire 0 GET /teams/candidates and disable Save
    const Wrapper = viewOnlySession.createWrapper(createTestQueryClient());
    render(
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <TeamFormModal
              opened
              target={{
                kind: 'edit',
                teamId: makeTeam().id,
                openSeq: 1,
                listQueryKey: teamsKeys.listTeams(12),
              }}
              stations={[STATION_A]}
              canManageTeams={false}
              sessionReady
              userId={12}
              isSubmitting={false}
              syncPhase="idle"
              submitError={null}
              partialCreatedTeam={null}
              settledTeam={makeTeam()}
              onClose={() => {}}
              onSubmit={() => {}}
            />
          </Wrapper>
        </MantineProvider>
      </I18nextProvider>,
    );
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
      true,
    );
    expect(candidatesCalls).toBe(0);
  });

  it('07B-S2 (GET error): GET /teams error while edit modal is open locks Save (0 PUT), offers reload path, and unlocks after reload succeeds', async () => {
    const teamA = makeTeam({
      id: 501,
      name: 'Nhóm Lỗi Tải Lại',
      lead_user_id: 101,
      members: [{ id: 103, full_name: 'KTV A1' }],
    });
    let teamsFetchCalls = 0;
    let putCalls = 0;
    const errorFetchDeferred = createDeferred<TeamDto[]>();
    const recoveryFetchDeferred = createDeferred<TeamDto[]>();

    vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
      if (method === 'GET' && reqPath === '/me/preferences') {
        return Promise.resolve(DEFAULT_PREF);
      }
      if (method === 'GET' && reqPath === '/stations') {
        return Promise.resolve([STATION_A]);
      }
      if (method === 'GET' && reqPath === '/teams') {
        teamsFetchCalls += 1;
        if (teamsFetchCalls === 1) {
          return Promise.resolve([teamA]);
        }
        if (teamsFetchCalls === 2) {
          return errorFetchDeferred.promise;
        }
        return recoveryFetchDeferred.promise;
      }
      if (method === 'GET' && reqPath === '/teams/candidates') {
        return Promise.resolve(CANDIDATES_A);
      }
      if (method === 'PUT' && reqPath === '/teams/501') {
        putCalls += 1;
        return Promise.resolve(teamA);
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
    });

    const session = createFakeSession({
      me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
    });
    const qc = createTestQueryClient();
    renderTeamsPage(session, qc);

    await waitFor(() => {
      expect(screen.getByTestId('team-row-501')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm Lỗi Tải Lại' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        false,
      );
    });

    // Trigger GET /teams refetch that fails with 500
    act(() => {
      void qc.invalidateQueries({ queryKey: teamsKeys.listTeams(3) });
    });
    await waitFor(() => {
      expect(teamsFetchCalls).toBe(2);
    });
    await act(async () => {
      errorFetchDeferred.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'list error'));
      try {
        await errorFetchDeferred.promise;
      } catch {
        // expected
      }
    });

    // Save button MUST remain locked, warning shown, and submitting emits 0 PUT
    const saveBtn = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
    await waitFor(() => {
      expect(saveBtn.disabled).toBe(true);
      expect(
        within(dialog).getByText(
          'Đang đồng bộ danh sách thành viên hiện tại của nhóm. Vui lòng đợi hoàn tất hoặc tải lại trước khi lưu.',
        ),
      ).toBeTruthy();
    });
    fireEvent.submit(dialog.querySelector('form')!);
    expect(putCalls).toBe(0);

    // Retry GET /teams via in-dialog Reload button (A5) -> succeeds -> Save unlocks
    const retryBtn = within(dialog).getByRole('button', { name: 'Tải lại' });
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(teamsFetchCalls).toBe(3);
    });
    act(() => {
      recoveryFetchDeferred.resolve([teamA]);
    });
    await waitFor(() => {
      expect(saveBtn.disabled).toBe(false);
    });
  });

  it('07B-S2 (stale callback A while B is open): captured submit callback of team A is rejected with 0 PUT when team B is open even though cache A is settled', async () => {
    const teamA = makeTeam({
      id: 501,
      name: 'Nhóm A',
      lead_user_id: 101,
      members: [{ id: 103, full_name: 'KTV A1' }],
    });
    const teamB = makeTeam({
      id: 502,
      name: 'Nhóm B',
      lead_user_id: 102,
      members: [{ id: 104, full_name: 'KTV A2' }],
    });
    let putCalls = 0;

    vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
      if (method === 'GET' && reqPath === '/me/preferences') {
        return Promise.resolve(DEFAULT_PREF);
      }
      if (method === 'GET' && reqPath === '/stations') {
        return Promise.resolve([STATION_A]);
      }
      if (method === 'GET' && reqPath === '/teams') {
        return Promise.resolve([teamA, teamB]);
      }
      if (method === 'GET' && reqPath === '/teams/candidates') {
        return Promise.resolve(CANDIDATES_A);
      }
      if (method === 'PUT') {
        putCalls += 1;
        return Promise.resolve(teamA);
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
    });

    const session = createFakeSession({
      me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
    });
    const qc = createTestQueryClient();
    renderTeamsPage(session, qc);

    await waitFor(() => {
      expect(screen.getByTestId('team-row-501')).toBeTruthy();
      expect(screen.getByTestId('team-row-502')).toBeTruthy();
    });

    // 1. Open Edit modal for Team A -> capture exact onSubmit callback & target openSeq of A
    fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm A' }));
    const dialogA = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(modalSpyState.latestProps?.target?.kind).toBe('edit');
    });
    const capturedOnSubmitA = modalSpyState.latestProps!.onSubmit;
    const capturedTargetA = modalSpyState.latestProps!.target!;
    expect(capturedTargetA.kind).toBe('edit');

    // 2. Close Team A and open Team B (cache for Team A is STILL settled!)
    fireEvent.click(within(dialogA).getByRole('button', { name: 'Đóng' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm B' }));
    const dialogB = await screen.findByRole('dialog');
    expect(within(dialogB).getByRole<HTMLInputElement>('textbox', { name: /Tên nhóm/ }).value).toBe(
      'Nhóm B',
    );

    // 3. Invoke stale callback of Team A while Team B is open -> MUST be rejected (0 PUT, Team B untouched!)
    await act(async () => {
      await capturedOnSubmitA({
        kind: 'edit',
        openSeq: capturedTargetA.openSeq,
        id: teamA.id,
        stationId: teamA.station_id,
        beforeTeam: teamA,
        input: {
          name: 'Nhóm A Cũ',
          lead_user_id: teamA.lead_user_id,
          active: true,
          member_ids: [103],
        },
      });
    });

    expect(putCalls).toBe(0);
    expect(within(dialogB).getByRole<HTMLInputElement>('textbox', { name: /Tên nhóm/ }).value).toBe(
      'Nhóm B',
    );
  });

  it('07B-S2 & A11: direct submit callback rejects all 5 unsettled cache states (invalidated+idle, missing id, missing members, error, fetching) and rejects stale openSeq after closing and re-opening the SAME team id', async () => {
    const teamA = makeTeam({
      id: 501,
      name: 'Nhóm S2 Độc Lập',
      lead_user_id: 101,
      members: [{ id: 103, full_name: 'KTV A1' }],
    });
    const teamB = makeTeam({
      id: 502,
      name: 'Nhóm Khác',
      lead_user_id: 102,
      members: [{ id: 104, full_name: 'KTV A2' }],
    });
    let putCalls = 0;
    let teamsFetchMode: 'ok' | 'error' | 'deferred' = 'ok';
    const fetchingDeferred = createDeferred<TeamDto[]>();

    vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
      if (method === 'GET' && reqPath === '/me/preferences') {
        return Promise.resolve(DEFAULT_PREF);
      }
      if (method === 'GET' && reqPath === '/stations') {
        return Promise.resolve([STATION_A]);
      }
      if (method === 'GET' && reqPath === '/teams') {
        if (teamsFetchMode === 'error') {
          return Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'boom'));
        }
        if (teamsFetchMode === 'deferred') {
          return fetchingDeferred.promise;
        }
        return Promise.resolve([teamA, teamB]);
      }
      if (method === 'GET' && reqPath === '/teams/candidates') {
        return Promise.resolve(CANDIDATES_A);
      }
      if (method === 'PUT') {
        putCalls += 1;
        return Promise.resolve(teamA);
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
    });

    const session = createFakeSession({
      me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
    });
    const qc = createTestQueryClient();
    renderTeamsPage(session, qc);

    await waitFor(() => {
      expect(screen.getByTestId('team-row-501')).toBeTruthy();
    });

    // Open Edit for team A and capture a live submit callback + openSeq
    fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm S2 Độc Lập' }));
    const dialog1 = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog1).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        false,
      );
    });
    const capturedSubmit = modalSpyState.latestProps!.onSubmit;
    const openSeq1 = modalSpyState.latestProps!.target!.openSeq;
    const teamsKey = teamsKeys.listTeams(3);

    const makeEditPayload = (openSeq: number): TeamFormSubmitPayload => ({
      kind: 'edit',
      openSeq,
      id: teamA.id,
      stationId: teamA.station_id,
      beforeTeam: teamA,
      input: {
        name: 'Nhóm S2 Độc Lập',
        lead_user_id: teamA.lead_user_id,
        active: true,
        member_ids: [103],
      },
    });

    // State 1: invalidated + idle (refetchType: 'none') -> 0 PUT + in-dialog Reload button visible
    act(() => {
      void qc.invalidateQueries({ queryKey: teamsKey, refetchType: 'none' });
    });
    const invState = qc.getQueryState(teamsKey);
    expect(invState?.isInvalidated).toBe(true);
    expect(invState?.fetchStatus).toBe('idle');
    await act(async () => {
      await capturedSubmit(makeEditPayload(openSeq1));
    });
    expect(putCalls).toBe(0);
    expect(await within(dialog1).findByRole('button', { name: 'Tải lại' })).toBeTruthy();

    // State 2: missing team id in cache -> 0 PUT
    act(() => {
      qc.setQueryData(teamsKey, [teamB]);
    });
    await act(async () => {
      await capturedSubmit(makeEditPayload(openSeq1));
    });
    expect(putCalls).toBe(0);

    // State 3: missing members array -> 0 PUT
    act(() => {
      qc.setQueryData(teamsKey, [
        { ...teamA, members: undefined as unknown as TeamDto['members'] },
        teamB,
      ]);
    });
    await act(async () => {
      await capturedSubmit(makeEditPayload(openSeq1));
    });
    expect(putCalls).toBe(0);

    // State 4: error -> 0 PUT
    teamsFetchMode = 'error';
    act(() => {
      void qc.invalidateQueries({ queryKey: teamsKey });
    });
    await waitFor(() => {
      expect(qc.getQueryState(teamsKey)?.status).toBe('error');
    });
    await act(async () => {
      await capturedSubmit(makeEditPayload(openSeq1));
    });
    expect(putCalls).toBe(0);

    // State 5: fetching -> 0 PUT
    teamsFetchMode = 'deferred';
    fireEvent.click(within(dialog1).getByRole('button', { name: 'Tải lại' }));
    await waitFor(() => {
      expect(qc.getQueryState(teamsKey)?.fetchStatus).toBe('fetching');
    });
    await act(async () => {
      await capturedSubmit(makeEditPayload(openSeq1));
    });
    expect(putCalls).toBe(0);

    // Recover list to settled
    teamsFetchMode = 'ok';
    act(() => {
      fetchingDeferred.resolve([teamA, teamB]);
    });
    await waitFor(() => {
      expect(within(dialog1).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        false,
      );
    });

    // Close and re-open the SAME team id (501) -> openSeq changes (openSeq2 !== openSeq1), teamId is identical!
    fireEvent.click(within(dialog1).getByRole('button', { name: 'Đóng' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm S2 Độc Lập' }));
    const dialog2 = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog2).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        false,
      );
    });
    const openSeq2 = modalSpyState.latestProps!.target!.openSeq;
    expect(openSeq2).not.toBe(openSeq1);

    // Invoke OLD callback with openSeq1 while SAME team id (501) is open with openSeq2 -> MUST be rejected (0 PUT)
    await act(async () => {
      await capturedSubmit(makeEditPayload(openSeq1));
    });
    expect(putCalls).toBe(0);
  });

  describe('L1 review fixes (A1–A8, A15, B1, B6, B7)', () => {
    it('A1: opening edit when members is missing waits for settled GET before initializing draft so changing only lead preserves all members', async () => {
      const teamWithoutMembers = makeTeam({
        id: 501,
        station_id: STATION_A.id,
        lead_user_id: 101,
        members: undefined as unknown as TeamDto['members'],
      });
      const teamWithTwoMembers = makeTeam({
        id: 501,
        station_id: STATION_A.id,
        lead_user_id: 101,
        members: [
          { id: 103, full_name: 'KTV A1' },
          { id: 104, full_name: 'KTV A2' },
        ],
      });
      const deferredFullGet = createDeferred<TeamDto[]>();
      let teamsGetCalls = 0;
      const putBodies: Array<Record<string, unknown>> = [];

      vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          teamsGetCalls += 1;
          if (teamsGetCalls === 1) {
            return Promise.resolve([teamWithoutMembers]);
          }
          return deferredFullGet.promise;
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          return Promise.resolve(CANDIDATES_A);
        }
        if (method === 'PUT' && reqPath === '/teams/501') {
          const body = opts?.body as Record<string, unknown>;
          putBodies.push(body);
          return Promise.resolve({
            ...teamWithTwoMembers,
            lead_user_id: body['lead_user_id'] as number,
          });
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await waitFor(() => {
        expect(screen.getByTestId('team-row-501')).toBeTruthy();
      });

      // Open edit while members is missing
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm Bảo Trì A1' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        true,
      );

      // Trigger GET reload via in-dialog Reload button (A5) that returns the full team with 2 members
      fireEvent.click(within(dialog).getByRole('button', { name: 'Tải lại' }));
      await waitFor(() => {
        expect(teamsGetCalls).toBe(2);
      });
      act(() => {
        deferredFullGet.resolve([teamWithTwoMembers]);
      });

      await waitFor(() => {
        const readyDialog = screen.getByRole('dialog');
        expect(within(readyDialog).getByLabelText<HTMLInputElement>('KTV A1').checked).toBe(true);
        expect(within(readyDialog).getByLabelText<HTMLInputElement>('KTV A2').checked).toBe(true);
      });

      const readyDialog = screen.getByRole('dialog');
      // Change ONLY lead and click Save -> PUT must preserve BOTH member ids
      selectMantineOption(
        within(readyDialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
        'Trưởng Nhóm A2 (Đang phụ trách nhóm khác)',
      );
      fireEvent.click(within(readyDialog).getByRole('button', { name: 'Lưu' }));

      await waitFor(() => {
        expect(putBodies.length).toBe(1);
      });
      expectExactIdSet(
        putBodies[0]?.['member_ids'] as number[],
        [103, 104],
        'A1: changing only lead after deferred members load must preserve both members',
      );
    });

    it('A2: beforeTeam uses opening snapshot so removing me in background cache before PUT still triggers refreshSession once', async () => {
      const meId = 103;
      const teamWithMe = makeTeam({
        id: 501,
        station_id: STATION_A.id,
        lead_user_id: 101,
        members: [
          { id: meId, full_name: 'KTV A1' },
          { id: 104, full_name: 'KTV A2' },
        ],
      });
      const teamWithoutMe = makeTeam({
        id: 501,
        station_id: STATION_A.id,
        lead_user_id: 101,
        members: [{ id: 104, full_name: 'KTV A2' }],
      });
      let refreshCalls = 0;
      let teamsGetCalls = 0;

      vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          teamsGetCalls += 1;
          return Promise.resolve([teamsGetCalls === 1 ? teamWithMe : teamWithoutMe]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          return Promise.resolve(CANDIDATES_A);
        }
        if (method === 'PUT' && reqPath === '/teams/501') {
          const body = opts?.body as Record<string, unknown>;
          return Promise.resolve({
            ...teamWithoutMe,
            name: body['name'] as string,
          });
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: meId, permissions: ['team.view', 'team.manage'] }),
        refreshSession: () => {
          refreshCalls += 1;
          return Promise.resolve(makeMe({ id: meId, permissions: ['team.view', 'team.manage'] }));
        },
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await waitFor(() => {
        expect(screen.getByTestId('team-row-501')).toBeTruthy();
      });

      // Open edit while me IS a member
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm Bảo Trì A1' }));
      const dialog = await screen.findByRole('dialog');
      await waitFor(() => {
        expect(within(dialog).getByLabelText<HTMLInputElement>('KTV A1').checked).toBe(true);
      });

      // Background GET updates cache to remove meId BEFORE user clicks Save
      act(() => {
        void qc.invalidateQueries({ queryKey: teamsKeys.listTeams(meId) });
      });
      await waitFor(() => {
        expect(teamsGetCalls).toBe(2);
      });
      await waitFor(() => {
        expect(
          within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        ).toBe(false);
      });

      // Save -> PUT returns team without meId -> compared to opening snapshot (meId was member), refreshSession MUST be called once
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(refreshCalls).toBe(1);
    });

    it('A3: POST succeeds with me as lead, PUT returns 409, /me returns 503 -> keeps dialog open with partial warning, 409 error, in-dialog Retry Session, and next Save sends ONLY PUT (1 POST total)', async () => {
      const meId = 3;
      const createdEmpty = makeTeam({
        id: 778,
        station_id: STATION_A.id,
        name: 'Nhóm A3 Ba Bước',
        lead_user_id: meId,
        members: [],
      });
      const updatedAfterRetry = makeTeam({
        id: 778,
        station_id: STATION_A.id,
        name: 'Nhóm A3 Ba Bước',
        lead_user_id: meId,
        members: [{ id: 104, full_name: 'KTV A2' }],
      });
      let postCalls = 0;
      let putCalls = 0;
      let meCalls = 0;
      let teamsList: TeamDto[] = [];

      const candidatesWithMe: TeamCandidateDto[] = [
        {
          id: meId,
          username: 'me.lead',
          full_name: 'Chính Tôi Lead',
          roles: ['TEAM_LEAD'],
          team_id: null,
        },
        ...CANDIDATES_A,
      ];

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          return Promise.resolve(teamsList);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          return Promise.resolve(candidatesWithMe);
        }
        if (method === 'POST' && reqPath === '/teams') {
          postCalls += 1;
          teamsList = [createdEmpty];
          return Promise.resolve(createdEmpty);
        }
        if (method === 'PUT' && reqPath === '/teams/778') {
          putCalls += 1;
          if (putCalls === 1) {
            return Promise.reject(
              new ApiRequestError(409, 'CONFLICT', 'conflict member', { user_id: 103 }),
            );
          }
          teamsList = [updatedAfterRetry];
          return Promise.resolve(updatedAfterRetry);
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: meId, permissions: ['team.view', 'team.manage'] }),
        refreshSession: () => {
          meCalls += 1;
          if (meCalls === 1) {
            return Promise.reject(new ApiRequestError(503, 'NETWORK', 'me offline'));
          }
          return Promise.resolve(makeMe({ id: meId, permissions: ['team.view', 'team.manage'] }));
        },
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await waitFor(() => {
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' }).disabled).toBe(
          false,
        );
      });

      fireEvent.click(screen.getByRole('button', { name: 'Tạo nhóm' }));
      const dialog = await screen.findByRole('dialog');
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
        'Trạm Con A',
      );
      fireEvent.change(within(dialog).getByRole('textbox', { name: /Tên nhóm/ }), {
        target: { value: 'Nhóm A3 Ba Bước' },
      });
      await waitFor(() => {
        expect(within(dialog).getByLabelText('KTV A1')).toBeTruthy();
      });
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
        'Chính Tôi Lead',
      );
      fireEvent.click(within(dialog).getByLabelText('KTV A1'));
      fireEvent.click(within(dialog).getByLabelText('KTV A2'));

      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      // Dialog MUST stay open with partial warning, 409 error, and in-dialog Retry Session button
      await waitFor(() => {
        expect(
          within(dialog).getByText(
            'Đã tạo nhóm "Nhóm A3 Ba Bước", nhưng chưa thêm được thành viên. Vui lòng kiểm tra lỗi và lưu lại để cập nhật thành viên.',
          ),
        ).toBeTruthy();
        expect(
          within(dialog).getByText('Thao tác không phù hợp với trạng thái hiện tại.'),
        ).toBeTruthy();
        expect(within(dialog).getByRole('button', { name: 'Thử lại cập nhật phiên' })).toBeTruthy();
      });
      expect(postCalls).toBe(1);
      expect(putCalls).toBe(1);
      expect(meCalls).toBe(1);

      // Click in-dialog Retry Session -> ONLY /me + GET (0 POST/PUT)
      fireEvent.click(within(dialog).getByRole('button', { name: 'Thử lại cập nhật phiên' }));
      await waitFor(() => {
        expect(meCalls).toBe(2);
        expect(
          within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        ).toBe(false);
      });
      expect(postCalls).toBe(1);
      expect(putCalls).toBe(1);

      // Uncheck conflicting member and Save -> ONLY PUT /teams/778 (total 1 POST)
      fireEvent.click(within(dialog).getByLabelText('KTV A1'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await waitFor(() => {
        expect(putCalls).toBe(2);
      });
      expect(postCalls).toBe(1);
    });

    it('A4: continue-members rejects unsettled cache and stale create callback after partial create (0 HTTP)', async () => {
      const createdEmpty = makeTeam({
        id: 779,
        station_id: STATION_A.id,
        name: 'Nhóm A4',
        lead_user_id: 101,
        members: [],
      });
      let postCalls = 0;
      let putCalls = 0;
      let teamsList: TeamDto[] = [];

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A, STATION_B]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          return Promise.resolve(teamsList);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          return Promise.resolve(CANDIDATES_A);
        }
        if (method === 'POST' && reqPath === '/teams') {
          postCalls += 1;
          teamsList = [createdEmpty];
          return Promise.resolve(createdEmpty);
        }
        if (method === 'PUT' && reqPath === '/teams/779') {
          putCalls += 1;
          if (putCalls === 1) {
            return Promise.reject(new ApiRequestError(409, 'CONFLICT', 'conflict'));
          }
          return Promise.resolve(createdEmpty);
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await waitFor(() => {
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' }).disabled).toBe(
          false,
        );
      });

      // Open create and trigger partial create
      fireEvent.click(screen.getByRole('button', { name: 'Tạo nhóm' }));
      const dialog = await screen.findByRole('dialog');
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
        'Trạm Con A',
      );
      fireEvent.change(within(dialog).getByRole('textbox', { name: /Tên nhóm/ }), {
        target: { value: 'Nhóm A4' },
      });
      await waitFor(() => {
        expect(within(dialog).getByLabelText('KTV A1')).toBeTruthy();
      });
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
        'Trưởng Nhóm A1',
      );
      fireEvent.click(within(dialog).getByLabelText('KTV A1'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await waitFor(() => {
        expect(modalSpyState.latestProps?.partialCreatedTeam?.id).toBe(779);
      });
      await waitFor(() => {
        expect(
          within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        ).toBe(false);
      });

      const capturedOnSubmit = modalSpyState.latestProps!.onSubmit;
      const openSeq = modalSpyState.latestProps!.target!.openSeq;

      // 1) Stale create callback with SAME openSeq after partialCreatedTeam exists -> MUST be rejected (0 POST)
      await act(async () => {
        await capturedOnSubmit({
          kind: 'create',
          openSeq,
          stationSelectionSeq: 1,
          input: {
            station_id: STATION_A.id,
            name: 'Nhóm A4',
            lead_user_id: 101,
            active: true,
          },
          memberIds: [103],
        });
      });
      expect(postCalls).toBe(1);

      // 2) Invalidate teams list with refetchType: 'none' (invalidated + idle) -> continue-members MUST be rejected (0 PUT)
      act(() => {
        void qc.invalidateQueries({
          queryKey: teamsKeys.listTeams(3),
          refetchType: 'none',
        });
      });
      await act(async () => {
        await capturedOnSubmit({
          kind: 'continue-members',
          openSeq,
          stationSelectionSeq: 1,
          createdTeam: createdEmpty,
          input: {
            name: 'Nhóm A4',
            lead_user_id: 101,
            active: true,
            member_ids: [104],
          },
        });
      });
      expect(putCalls).toBe(1);

      // 3) Invalidated + idle shows in-dialog Reload button (A5) -> clicking it reloads and unlocks Save
      const reloadBtn = await within(dialog).findByRole('button', { name: 'Tải lại' });
      fireEvent.click(reloadBtn);
      await waitFor(() => {
        expect(
          within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        ).toBe(false);
      });
    });

    it('A4 (cross-station filter): partial create at Station A while page filters Station B resets page filter so created team settles and next Save sends ONLY PUT', async () => {
      const createdAtA = makeTeam({
        id: 780,
        station_id: STATION_A.id,
        name: 'Nhóm A4 Khác Trạm',
        lead_user_id: 101,
        members: [],
      });
      let postCalls = 0;
      let putCalls = 0;
      let allTeams: TeamDto[] = [];

      vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A, STATION_B]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          const sid = opts?.query?.['station_id'];
          if (sid !== undefined) {
            return Promise.resolve(allTeams.filter((tm) => tm.station_id === sid));
          }
          return Promise.resolve(allTeams);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          const sid = opts?.query?.['station_id'];
          return Promise.resolve(sid === STATION_B.id ? CANDIDATES_B : CANDIDATES_A);
        }
        if (method === 'POST' && reqPath === '/teams') {
          postCalls += 1;
          allTeams = [createdAtA];
          return Promise.resolve(createdAtA);
        }
        if (method === 'PUT' && reqPath === '/teams/780') {
          putCalls += 1;
          if (putCalls === 1) {
            return Promise.reject(new ApiRequestError(409, 'CONFLICT', 'conflict'));
          }
          const updated = { ...createdAtA, members: [{ id: 104, full_name: 'KTV A2' }] };
          allTeams = [updated];
          return Promise.resolve(updated);
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await waitFor(() => {
        expect(
          screen.getByRole<HTMLInputElement>('combobox', { name: 'Lọc theo trạm' }).disabled,
        ).toBe(false);
      });

      // Page filter set to Station B and wait for filtered list to settle
      const pageFilter = screen.getByRole<HTMLInputElement>('combobox', { name: 'Lọc theo trạm' });
      selectMantineOption(pageFilter, 'Trạm Con B');
      await waitFor(() => {
        expect(pageFilter.value).toBe('Trạm Con B');
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' }).disabled).toBe(
          false,
        );
      });

      // Open create modal, switch form station to Station A, submit -> POST ok, PUT 409
      fireEvent.click(screen.getByRole('button', { name: 'Tạo nhóm' }));
      const dialog = await screen.findByRole('dialog');
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
        'Trạm Con A',
      );
      fireEvent.change(within(dialog).getByRole('textbox', { name: /Tên nhóm/ }), {
        target: { value: 'Nhóm A4 Khác Trạm' },
      });
      await waitFor(() => {
        expect(within(dialog).getByLabelText('KTV A1')).toBeTruthy();
      });
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
        'Trưởng Nhóm A1',
      );
      fireEvent.click(within(dialog).getByLabelText('KTV A1'));
      fireEvent.click(within(dialog).getByLabelText('KTV A2'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      // Page filter MUST switch to all stations so createdAtA settles, unlocking Save
      await waitFor(() => {
        expect(pageFilter.value).toBe('Tất cả trạm trong phạm vi');
        expect(
          within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        ).toBe(false);
      });
      expect(postCalls).toBe(1);
      expect(putCalls).toBe(1);

      // Uncheck KTV A1 and Save -> ONLY PUT /teams/780 (0 second POST)
      fireEvent.click(within(dialog).getByLabelText('KTV A1'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
      await waitFor(() => {
        expect(putCalls).toBe(2);
      });
      expect(postCalls).toBe(1);
    });

    it('A6: edit modal for team whose station is outside scope fires 0 GET /teams/candidates and disables Save', async () => {
      const outOfScopeTeam = makeTeam({
        id: 599,
        station_id: 999,
        name: 'Nhóm Ngoài Phạm Vi',
        lead_user_id: 101,
        members: [{ id: 103, full_name: 'KTV A1' }],
      });
      let candidatesCalls = 0;

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          return Promise.resolve([outOfScopeTeam]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          candidatesCalls += 1;
          return Promise.resolve(CANDIDATES_A);
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await waitFor(() => {
        expect(screen.getByTestId('team-row-599')).toBeTruthy();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm Ngoài Phạm Vi' }));
      const dialog = await screen.findByRole('dialog');

      expect(candidatesCalls).toBe(0);
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        true,
      );
    });

    it('A7: 403/404 on candidates evicts cached candidates so lead column reverts to em-dash; 403/404 on teams closes open edit modal', async () => {
      const teamExternalLead = makeTeam({
        id: 505,
        station_id: STATION_A.id,
        name: 'Nhóm A7',
        lead_user_id: 102,
        members: [],
      });
      let candidatesShouldFail = false;

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          return Promise.resolve([teamExternalLead]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          if (candidatesShouldFail) {
            return Promise.reject(new ApiRequestError(403, 'FORBIDDEN', 'denied'));
          }
          return Promise.resolve(CANDIDATES_A);
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await waitFor(() => {
        expect(screen.getByTestId('team-row-505')).toBeTruthy();
      });

      // Seed candidates cache and filter by Station A -> lead name appears
      const candidateKey = orgKeys.listCandidates(3, { station_id: STATION_A.id });
      act(() => {
        qc.setQueryData(candidateKey, CANDIDATES_A);
      });
      selectMantineOption(screen.getByRole('combobox', { name: 'Lọc theo trạm' }), 'Trạm Con A');
      await waitFor(() => {
        expect(
          within(screen.getByTestId('team-row-505')).getByText(
            'Trưởng Nhóm A2 (Đang phụ trách nhóm khác)',
          ),
        ).toBeTruthy();
      });

      // Now open Edit and trigger 403 on candidates
      candidatesShouldFail = true;
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm A7' }));
      const dialog = await screen.findByRole('dialog');
      act(() => {
        void qc.invalidateQueries({ queryKey: candidateKey });
      });

      await waitFor(() => {
        expectSafe(
          qc.getQueryData(candidateKey) === undefined,
          'A7: 403 on candidates must evict candidate cache entry',
        );
      });
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        true,
      );

      // Close modal -> lead column MUST revert to em-dash (never resurface denied candidate name)
      fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(within(screen.getByTestId('team-row-505')).getByText('—')).toBeTruthy();
    });

    it('A7 (403/404 on teams & 404 on candidates): evicts cache, closes open edit modal with 0 writes, and prevents stale resurfacing', async () => {
      const teamA = makeTeam({
        id: 508,
        station_id: STATION_A.id,
        name: 'Nhóm A7 404',
        lead_user_id: 101,
        members: [{ id: 103, full_name: 'KTV A1' }],
      });
      let teamsErrorStatus: 403 | 404 | null = null;
      let candidatesErrorStatus: 404 | null = null;
      let putCalls = 0;

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          if (teamsErrorStatus !== null) {
            return Promise.reject(
              new ApiRequestError(
                teamsErrorStatus,
                teamsErrorStatus === 403 ? 'FORBIDDEN' : 'NOT_FOUND',
                'denied',
              ),
            );
          }
          return Promise.resolve([teamA]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          if (candidatesErrorStatus !== null) {
            return Promise.reject(new ApiRequestError(404, 'NOT_FOUND', 'not found'));
          }
          return Promise.resolve(CANDIDATES_A);
        }
        if (method === 'PUT') {
          putCalls += 1;
          return Promise.resolve(teamA);
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await waitFor(() => {
        expect(screen.getByTestId('team-row-508')).toBeTruthy();
      });

      // Open Edit modal -> capture submit callback
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm A7 404' }));
      const dialog = await screen.findByRole('dialog');
      await waitFor(() => {
        expect(within(dialog).getByLabelText('KTV A1')).toBeTruthy();
      });
      const capturedSubmit = modalSpyState.latestProps!.onSubmit;
      const openSeq = modalSpyState.latestProps!.target!.openSeq;

      // 404 on candidates evicts candidate cache entry
      const candidateKey = orgKeys.listCandidates(3, { station_id: STATION_A.id });
      candidatesErrorStatus = 404;
      act(() => {
        void qc.invalidateQueries({ queryKey: candidateKey });
      });
      await waitFor(() => {
        expectSafe(
          qc.getQueryData(candidateKey) === undefined,
          'A7: 404 on candidates must evict candidate cache',
        );
      });

      // 403 on teams evicts teams cache AND closes open edit modal
      teamsErrorStatus = 403;
      const teamsKey = teamsKeys.listTeams(3);
      act(() => {
        void qc.invalidateQueries({ queryKey: teamsKey });
      });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
        expectSafe(
          qc.getQueryData(teamsKey) === undefined,
          'A7: 403 on teams must evict teams cache',
        );
      });
      expect(screen.queryByTestId('team-row-508')).toBeNull();

      // Invoking captured edit callback after 403 close MUST send 0 PUT
      await act(async () => {
        await capturedSubmit({
          kind: 'edit',
          openSeq,
          id: teamA.id,
          stationId: teamA.station_id,
          beforeTeam: teamA,
          input: {
            name: 'Nhóm A7 404',
            lead_user_id: 101,
            active: true,
            member_ids: [103],
          },
        });
      });
      expect(putCalls).toBe(0);

      // Retry with 404 on teams -> still keeps cache empty and no stale row
      teamsErrorStatus = 404;
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await waitFor(() => {
        expectSafe(
          qc.getQueryData(teamsKey) === undefined,
          'A7: 404 on teams must keep teams cache empty',
        );
      });
      expect(screen.queryByTestId('team-row-508')).toBeNull();
    });

    it('A8: ListPreferences reset clears selectedStationId to all stations when reset succeeds and keeps it on reset error', async () => {
      const teamQueries: Array<Record<string, unknown> | undefined> = [];
      const prefPutBodies: Array<Record<string, unknown>> = [];
      let failReset = false;

      vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'PUT' && reqPath === '/me/preferences') {
          prefPutBodies.push((opts?.body ?? {}) as Record<string, unknown>);
          if (failReset) {
            return Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'reset fail'));
          }
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A, STATION_B]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          teamQueries.push(opts?.query);
          return Promise.resolve([]);
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await waitFor(() => {
        expect(teamQueries.length).toBeGreaterThanOrEqual(1);
        expect(
          screen.getByRole<HTMLInputElement>('combobox', { name: 'Lọc theo trạm' }).disabled,
        ).toBe(false);
      });

      // Select Station A
      const stationFilter = screen.getByRole<HTMLInputElement>('combobox', {
        name: 'Lọc theo trạm',
      });
      selectMantineOption(stationFilter, 'Trạm Con A');
      await waitFor(() => {
        expect(stationFilter.value).toBe('Trạm Con A');
      });

      // Open preferences modal and click Reset when reset fails -> MUST keep Station A
      failReset = true;
      fireEvent.click(screen.getByRole('button', { name: 'Cột hiển thị' }));
      const prefDialog = await screen.findByRole('dialog');
      fireEvent.click(within(prefDialog).getByRole('button', { name: 'Đặt lại mặc định' }));
      await waitFor(() => {
        expect(prefPutBodies.length).toBe(1);
      });
      expect(stationFilter.value).toBe('Trạm Con A');

      // Retry Reset when reset succeeds -> MUST clear station filter back to All stations, drop station_id in GET, and PUT preferences has no station id
      failReset = false;
      fireEvent.click(within(prefDialog).getByRole('button', { name: 'Đặt lại mặc định' }));
      await waitFor(() => {
        expect(prefPutBodies.length).toBe(2);
      });
      await waitFor(() => {
        expect(stationFilter.value).toBe('Tất cả trạm trong phạm vi');
      });
      const lastGetQuery = teamQueries[teamQueries.length - 1];
      expectSafe(
        lastGetQuery === undefined || !('station_id' in lastGetQuery),
        'A8: GET /teams after reset must drop station_id',
      );
      const lastPrefPut = prefPutBodies[prefPutBodies.length - 1];
      const filtersJson = lastPrefPut?.['filters_json'];
      expectSafe(
        lastPrefPut !== undefined &&
          (filtersJson === null ||
            (typeof filtersJson === 'object' &&
              filtersJson !== undefined &&
              Object.keys(filtersJson).length === 0)),
        'A8: PUT /me/preferences after reset must not contain station filter id',
      );
    });

    it('A15: form blocks submitting more than 500 members before POST with clear i18n error', async () => {
      const manyCandidates: TeamCandidateDto[] = Array.from({ length: 501 }, (_, idx) => ({
        id: 1000 + idx,
        username: `u.${idx}`,
        full_name: idx === 0 ? 'Trưởng 501' : `KTV ${idx}`,
        roles: idx === 0 ? ['TEAM_LEAD'] : ['ENG'],
        team_id: null,
      }));
      const teamWith501 = makeTeam({
        id: 555,
        station_id: STATION_A.id,
        name: 'Nhóm 501',
        lead_user_id: 1000,
        members: manyCandidates.map((c) => ({ id: c.id, full_name: c.full_name })),
      });
      let putCalls = 0;

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          return Promise.resolve([teamWith501]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          return Promise.resolve(manyCandidates);
        }
        if (method === 'PUT') {
          putCalls += 1;
          return Promise.resolve(teamWith501);
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await waitFor(() => {
        expect(screen.getByTestId('team-row-555')).toBeTruthy();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm 501' }));
      const dialog = await screen.findByRole('dialog');

      await waitFor(() => {
        expect(
          within(dialog).getByText('Một nhóm chỉ được chọn tối đa 500 thành viên.'),
        ).toBeTruthy();
      });
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        true,
      );
      fireEvent.submit(dialog.querySelector('form')!);
      expect(putCalls).toBe(0);

      // Uncheck 1 member (down to 500) -> error disappears, Save unlocks and sends PUT
      fireEvent.click(within(dialog).getByLabelText('KTV 500'));
      await waitFor(() => {
        expect(
          within(dialog).queryByText('Một nhóm chỉ được chọn tối đa 500 thành viên.'),
        ).toBeNull();
        expect(
          within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        ).toBe(false);
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
      await waitFor(() => {
        expect(putCalls).toBe(1);
      });
    });

    it('B1: notice banners wrap 200-char unbroken team name with overflow-wrap anywhere', async () => {
      const longName = 'A'.repeat(200);
      const teamLong = makeTeam({ id: 506, name: longName, members: [] });

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          return Promise.resolve([teamLong]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          return Promise.resolve(CANDIDATES_A);
        }
        if (method === 'PUT' && reqPath === '/teams/506') {
          return Promise.resolve(teamLong);
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await waitFor(() => {
        expect(screen.getByTestId('team-row-506')).toBeTruthy();
      });

      fireEvent.click(screen.getByRole('button', { name: `Sửa nhóm ${longName}` }));
      const dialog = await screen.findByRole('dialog');
      await waitFor(() => {
        expect(
          within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        ).toBe(false);
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      const statusBanner = await screen.findByRole('status');
      const noticeSpan = statusBanner.querySelector('span');
      expect(noticeSpan?.style.overflowWrap).toBe('anywhere');
    });

    it('B6: singular/plural i18n formatting for 0, 1, 2 in EN and VI', async () => {
      await i18n.changeLanguage('en');
      expect(i18n.t('teams:teams.summaryCount', { count: 0 })).toBe('Total 0 teams');
      expect(i18n.t('teams:teams.summaryCount', { count: 1 })).toBe('Total 1 team');
      expect(i18n.t('teams:teams.summaryCount', { count: 2 })).toBe('Total 2 teams');
      expect(i18n.t('teams:teams.memberCount', { count: 0 })).toBe('0 members');
      expect(i18n.t('teams:teams.memberCount', { count: 1 })).toBe('1 member');
      expect(i18n.t('teams:teams.memberCount', { count: 2 })).toBe('2 members');

      await i18n.changeLanguage('vi');
      expect(i18n.t('teams:teams.summaryCount', { count: 0 })).toBe('Tổng 0 nhóm');
      expect(i18n.t('teams:teams.summaryCount', { count: 1 })).toBe('Tổng 1 nhóm');
      expect(i18n.t('teams:teams.summaryCount', { count: 2 })).toBe('Tổng 2 nhóm');
      expect(i18n.t('teams:teams.memberCount', { count: 0 })).toBe('0 thành viên');
      expect(i18n.t('teams:teams.memberCount', { count: 1 })).toBe('1 thành viên');
      expect(i18n.t('teams:teams.memberCount', { count: 2 })).toBe('2 thành viên');
    });

    it('B7: mobile card renders status Badge as span without nesting div inside p', async () => {
      media?.restore();
      media = mockMediaWidth(24);

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          return Promise.resolve([makeTeam({ id: 507, active: true })]);
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      const card = await screen.findByTestId('team-row-507');
      const statusText = within(card).getByText('Hoạt động');
      const badgeRoot = statusText.closest('.mantine-Badge-root');
      expect(badgeRoot?.tagName).toBe('SPAN');
      expect(card.querySelector('p div')).toBeNull();
    });
  });
});
