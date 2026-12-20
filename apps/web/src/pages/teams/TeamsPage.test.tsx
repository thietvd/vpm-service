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

describe('AD-06 TeamsPage & TeamFormModal', () => {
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

  it('07B-3 & 07B-S1: switching station A -> B on create form clears A immediately before B returns; late GET A after B does not overwrite B', async () => {
    const getA1 = createDeferred<TeamCandidateDto[]>();
    const getA2 = createDeferred<TeamCandidateDto[]>();
    const getB = createDeferred<TeamCandidateDto[]>();
    let aCalls = 0;
    const postBodies: Array<Record<string, unknown>> = [];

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
          return aCalls === 1 ? getA1.promise : getA2.promise;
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

    // Fill name & select station A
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
    });

    // Pick lead A1 and member KTV A1
    selectMantineOption(
      within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
      'Trưởng Nhóm A1',
    );
    fireEvent.click(within(dialog).getByLabelText('KTV A1'));
    expect(within(dialog).getByLabelText<HTMLInputElement>('KTV A1').checked).toBe(true);

    // Trigger a refetch of station A candidates so GET A#2 is in-flight
    void qc.invalidateQueries({
      queryKey: orgKeys.listCandidates(3, { station_id: STATION_A.id }),
    });
    await waitFor(() => {
      expect(aCalls).toBe(2);
    });

    // Switch station to B BEFORE GET A#2 and BEFORE GET B resolve
    selectMantineOption(
      within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
      'Trạm Con B',
    );

    // Immediately: A's candidates, lead, and members are cleared BEFORE B resolves!
    expect(within(dialog).queryByLabelText('KTV A1')).toBeNull();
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
    });

    // Now resolve late GET A#2 AFTER GET B -> must NOT leak A's candidates into B!
    act(() => {
      getA2.resolve(CANDIDATES_A);
    });
    expect(within(dialog).queryByLabelText('KTV A1')).toBeNull();
    expect(within(dialog).getByLabelText('KTV B1')).toBeTruthy();

    // Lead dropdown must only have B1, never A1
    const leadBoxB = within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ });
    fireEvent.click(leadBoxB);
    const leadListB = getComboboxListbox(leadBoxB);
    const leadB1Opt = findOptionInListbox(leadListB, 'Trưởng Nhóm B1');
    expect(leadB1Opt).toBeTruthy();
    expect(findOptionInListbox(leadListB, 'Trưởng Nhóm A1')).toBeUndefined();
    fireEvent.click(leadB1Opt!);

    // Submit -> sends station B and lead B1, NEVER station A's lead (101)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    await waitFor(() => {
      expect(postBodies.length).toBe(1);
    });
    expect(postBodies[0]?.['lead_user_id']).not.toBe(101);
    expect(postBodies[0]).toMatchObject({
      station_id: STATION_B.id,
      lead_user_id: 201,
    });
  });

  it('07B-6 & 07B-7: translates 422 TEAM_LEAD_NOT_ELIGIBLE, TEAM_LEAD_OUT_OF_SCOPE, TEAM_MEMBER_OUT_OF_SCOPE, and 409 CONFLICT in vi/en without exposing details ids', async () => {
    const errorCases: Array<{
      error: ApiRequestError;
      viText: string;
      enText: string;
      forbiddenLeak: string;
    }> = [
      {
        error: new ApiRequestError(422, 'TEAM_LEAD_NOT_ELIGIBLE', 'raw ineligible 9991'),
        viText: 'Người được chọn không đủ điều kiện làm trưởng nhóm.',
        enText: 'The selected user is not eligible to be a team lead.',
        forbiddenLeak: '9991',
      },
      {
        error: new ApiRequestError(422, 'TEAM_LEAD_OUT_OF_SCOPE', 'raw lead scope 9992'),
        viText: 'Trưởng nhóm được chọn nằm ngoài phạm vi trạm của nhóm.',
        enText: "The selected team lead is outside the team's station scope.",
        forbiddenLeak: '9992',
      },
      {
        error: new ApiRequestError(422, 'TEAM_MEMBER_OUT_OF_SCOPE', 'raw member scope', {
          user_ids: [8881, 8882],
        }),
        viText: 'Thành viên được chọn nằm ngoài phạm vi trạm của nhóm.',
        enText: "The selected member is outside the team's station scope.",
        forbiddenLeak: '8881',
      },
      {
        error: new ApiRequestError(409, 'CONFLICT', 'raw conflict', {
          user_id: 7771,
        }),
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
                  team: makeTeam(),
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
                editTeamSettled
                onClose={() => {}}
                onSubmit={() => {}}
              />
            </Wrapper>
          </MantineProvider>
        </I18nextProvider>,
      );

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(c.viText)).toBeTruthy();
      expectSafe(
        !(dialog.textContent ?? '').includes(c.forbiddenLeak),
        'Error display must never leak ids from details or raw message',
      );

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
                  team: makeTeam(),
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
                editTeamSettled
                onClose={() => {}}
                onSubmit={() => {}}
              />
            </Wrapper>
          </MantineProvider>
        </I18nextProvider>,
      );
      expect(within(dialog).getByText(c.enText)).toBeTruthy();
      expectSafe(
        !(dialog.textContent ?? '').includes(c.forbiddenLeak),
        'English error display must never leak ids from details or raw message',
      );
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
                team: teamA,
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
              editTeamSettled={false}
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
                team: teamB,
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
              editTeamSettled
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
    const reloadAfterPartialStarted = createDeferred<void>();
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
          reloadAfterPartialStarted.resolve();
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

    // Wait for partial failure alert & K7 reload to begin
    await reloadAfterPartialStarted.promise;
    await waitFor(() => {
      expect(
        within(dialog).getByText(
          'Đã tạo nhóm "Nhóm 2 Bước", nhưng chưa thêm được thành viên. Vui lòng kiểm tra lỗi và lưu lại để cập nhật thành viên.',
        ),
      ).toBeTruthy();
      expect(
        within(dialog).getByText('Thao tác không phù hợp với trạng thái hiện tại.'),
      ).toBeTruthy();
    });
    expect(postCalls).toBe(1);
    expect(putCalls).toBe(1);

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
                team: makeTeam(),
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
              editTeamSettled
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

    // Retry GET /teams via ErrorState retry button -> succeeds -> Save unlocks
    const retryBtn = screen.getByRole('button', { name: 'Thử lại' });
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
});
