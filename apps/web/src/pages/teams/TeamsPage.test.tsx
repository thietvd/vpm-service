import '../../../test/helpers/safe-dom';
import { MantineProvider } from '@mantine/core';
import { QueryObserver, type QueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import type { MeDto, StationDto, TeamCandidateDto, TeamDto, UserPreferenceDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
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
import { subscribeRefusals } from '../../queries/read-denials';
import * as teamMutationsModule from '../../queries/teams';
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
const RAW_TEAM_ERROR_CANARY = 'CANARY_TEAM_ERROR_RAW';
const TEAM_ERROR_CANARY_ID = 777103;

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
  version: 1,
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
  version: 1,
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
    lead_full_name: 'Trưởng Nhóm A1',
    active: true,
    members: [
      { id: 103, full_name: 'KTV A1' },
      { id: 104, full_name: 'KTV A2' },
    ],
    version: 1,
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
    throw new Error('Option not found in Select listbox');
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

    const keyA = orgKeys.listCandidates(3, { station_id: STATION_A.id });
    const observerA = new QueryObserver(qc, { queryKey: keyA, enabled: false });
    const stopObservingA = observerA.subscribe(() => {});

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

    // Keep A observed until a distinct late response has actually reached its cache.
    const lateCandidate = { ...CANDIDATES_A[0]!, id: 198, full_name: 'Ứng viên A đến muộn' };
    act(() => {
      lateA.resolve([...CANDIDATES_A, lateCandidate]);
    });
    try {
      await waitFor(() => {
        const stateA = qc.getQueryState<TeamCandidateDto[]>(keyA);
        expect(stateA?.fetchStatus).toBe('idle');
        expectSafe(
          stateA?.data?.some(({ id }) => id === lateCandidate.id) === true,
          'Late response must be applied to the cache of station A',
        );
      });
    } finally {
      stopObservingA();
    }
    expect(within(dialog).queryByLabelText(lateCandidate.full_name)).toBeNull();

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
      const leadInput = Array.from(
        dialog.querySelectorAll<HTMLInputElement>('input[role="combobox"]'),
      ).find((input) =>
        Array.from(input.labels ?? []).some((label) =>
          /Trưởng nhóm|Team lead/.test(label.textContent ?? ''),
        ),
      );
      expectSafe(leadInput !== undefined, 'Team lead field must be present');
      const leadWrapper = leadInput?.closest('.mantine-InputWrapper-root');
      const alerts = dialog.querySelectorAll('[role="alert"]');
      // form > phần cuộn > cột nội dung
      const formStack = dialog.querySelector('form > div > div');
      expectSafe(formStack !== null, 'Dialog content stack must be present');

      if (placement === 'lead_field') {
        expectSafe(
          (leadWrapper?.textContent ?? '').includes(expectedText),
          '422 lead error must be attached to the Team Lead field wrapper',
        );
        expectSafe(
          !Array.from(alerts).some((a) => (a.textContent ?? '').includes(expectedText)),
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
        const membersAlert = dialog.querySelector(
          '[data-testid="team-members-section"] [role="alert"]',
        );
        expectSafe(
          membersAlert?.textContent?.trim() === expectedText,
          '422 member error must be attached to the members section',
        );
      } else {
        // 409 CONFLICT -> top generalError alert inside FormModalShell, NOT on lead field
        const region = formStack?.firstElementChild;
        const firstAlert = region?.firstElementChild;
        expectSafe(
          region?.getAttribute('data-testid') === 'form-modal-notice' &&
            firstAlert?.getAttribute('role') === 'alert' &&
            (firstAlert.textContent ?? '').includes(expectedText),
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
                conflict={null}
                partialCreatedTeam={null}
                settledTeam={makeTeam()}
                onLatestLoaded={() => {}}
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
                conflict={null}
                partialCreatedTeam={null}
                settledTeam={makeTeam()}
                onLatestLoaded={() => {}}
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
              conflict={null}
              partialCreatedTeam={null}
              settledTeam={undefined}
              onLatestLoaded={() => {}}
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
              conflict={null}
              partialCreatedTeam={null}
              settledTeam={teamB}
              onLatestLoaded={() => {}}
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

  it.each([
    ['shows the partial notice and refreshes K7', 'notice'],
    ['saves again with only PUT to the created id', 'continue'],
    ['retries a failed post-create GET without writes and keeps the draft and id', 'reload-error'],
  ] as const)('07B-8 & 07B-S3 & KC-12 (UI): %s', async (_description, scenario) => {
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
    const putTargets: string[] = [];
    let savedMembers: number[] | undefined;
    let teamsList: TeamDto[] = [];
    const reloadAfterPartialData = createDeferred<TeamDto[]>();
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
      if (method === 'PUT' && reqPath.startsWith('/teams/')) {
        putCalls += 1;
        putTargets.push(reqPath);
        savedMembers = (opts?.body as { member_ids: number[] }).member_ids;
        if (putCalls === 1) {
          return Promise.reject(
            new ApiRequestError(409, 'CONFLICT', RAW_TEAM_ERROR_CANARY, {
              user_id: TEAM_ERROR_CANARY_ID,
            }),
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

    await waitFor(() => {
      expect(postCalls).toBe(1);
      expect(putCalls).toBe(1);
      expect(modalSpyState.latestProps?.isSubmitting).toBe(false);
    });

    if (scenario === 'notice') {
      const dialogText = dialog.textContent ?? '';
      expectSafe(
        !dialogText.includes(RAW_TEAM_ERROR_CANARY) &&
          !dialogText.includes(String(TEAM_ERROR_CANARY_ID)),
        'PUT error must not expose raw server message or details',
      );
      expectSafe(
        dialogText.includes(
          'Đã tạo nhóm "Nhóm 2 Bước", nhưng chưa thêm được thành viên. Vui lòng kiểm tra lỗi và lưu lại để cập nhật thành viên.',
        ),
        'Partial create must display the saved-team notice',
      );
      expectSafe(
        dialogText.includes('Thao tác không phù hợp với trạng thái hiện tại.'),
        'Partial create must display the mapped PUT error',
      );
      expect(invalidateSpy).toHaveBeenCalledTimes(5);
      expect(teamsGetCalls).toBe(2);
    }

    if (scenario === 'continue') {
      // Ensure the list is fresh even if a regression skipped K7. This case checks routing of Save.
      void qc.refetchQueries(
        { queryKey: teamsKeys.listTeams(3), exact: true },
        { cancelRefetch: false },
      );
    }
    if (scenario === 'reload-error') {
      await waitFor(() => expect(teamsGetCalls).toBe(2));
      act(() => reloadAfterPartialData.reject(new ApiRequestError(503, 'HTTP_ERROR', 'offline')));
      await waitFor(() => expect(qc.getQueryState(teamsKeys.listTeams(3))?.status).toBe('error'));
      fireEvent.change(within(dialog).getByRole('textbox', { name: /Tên nhóm/ }), {
        target: { value: 'Nháp sau lỗi tải danh sách' },
      });
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        true,
      );
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Tải lại' }));
      await waitFor(() => expect(teamsGetCalls).toBe(3));
      expect(postCalls).toBe(1);
      expect(putCalls).toBe(1);
      expect(modalSpyState.latestProps?.partialCreatedTeam?.id).toBe(777);
    } else {
      await waitFor(() => expect(teamsGetCalls).toBe(2));
      act(() => {
        reloadAfterPartialData.resolve([createdEmpty]);
      });
    }

    await waitFor(() => {
      expect(screen.getByTestId('team-row-777')).toBeTruthy();
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        false,
      );
    });
    if (scenario === 'reload-error') {
      expectSafe(
        within(dialog).getByRole<HTMLInputElement>('textbox', { name: /Tên nhóm/ }).value ===
          'Nháp sau lỗi tải danh sách',
        'Team-list retry must preserve the name draft',
      );
      expect(within(dialog).getByLabelText<HTMLInputElement>('KTV A1').checked).toBe(true);
      expect(within(dialog).getByLabelText<HTMLInputElement>('KTV A2').checked).toBe(true);
      expect(teamsGetCalls).toBe(3);
    }

    // Uncheck conflicting KTV A1, keep KTV A2, and click Save again -> MUST ONLY SEND PUT /teams/777 (0 second POST!)
    fireEvent.click(within(dialog).getByLabelText('KTV A1'));
    await waitFor(() => {
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        false,
      );
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

    await waitFor(() => {
      expect(postCalls).toBe(1);
      expect(putCalls).toBe(2);
      expectSafe(putTargets[1] === '/teams/777', 'Next Save must PUT the already-created team');
    });
    expectExactIdSet(savedMembers ?? [], [104], 'Next Save keeps the edited member draft');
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
      expectSafe(
        Array.from(document.querySelectorAll('[role="alert"]')).some((alert) =>
          alert.textContent?.includes(
            'Đã lưu nhóm "Nhóm Của Tôi", nhưng chưa cập nhật được phiên làm việc.',
          ),
        ),
        'A failed session refresh must show the saved-team notice',
      );
    });
    expect(postCalls).toBe(1);
    expect(meRefreshCalls).toBe(1);

    // Step 2: Click "Thử lại cập nhật phiên" -> calls refreshSession (0 write re-send), then GET #2 fails!
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại cập nhật phiên' }));
    await waitFor(() => {
      expectSafe(
        Array.from(document.querySelectorAll('[role="alert"]')).some((alert) =>
          alert.textContent?.includes(
            'Đã lưu nhóm "Nhóm Của Tôi", nhưng chưa tải lại được danh sách nhóm.',
          ),
        ),
        'A failed reload must show the saved-team notice',
      );
    });
    expect(postCalls).toBe(1);
    expect(meRefreshCalls).toBe(2);
    expect(teamsGetCalls).toBe(2);

    // Step 3: Click reload retry -> triggers GET #3 (still 0 extra POST)
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    await waitFor(() => {
      expect(teamsGetCalls).toBe(3);
    });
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

  it('cột Trưởng nhóm hiện tên máy chủ trả, kể cả khi trưởng không phải thành viên, không gọi ứng viên', async () => {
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
      lead_full_name: 'Trưởng Nhóm A2',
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
    expect(within(screen.getByTestId('team-row-901')).getByText('Trưởng Nhóm A1')).toBeTruthy();
    expect(within(screen.getByTestId('team-row-902')).getByText('Trưởng Nhóm A2')).toBeTruthy();
    expectSafe(
      !(screen.getByTestId('team-row-902').textContent ?? '').includes('#102'),
      'Lead column must never render raw #<id>',
    );
  });

  it('AD-06: đổi cột, lưu, gỡ màn rồi mở lại thì hiện đúng cột đã lưu ở AD-06', async () => {
    // Như máy chủ: mỗi mã màn một bản riêng, chưa lưu thì trả null.
    const saved = new Map<unknown, unknown>([
      ['CU-01', { screen_code: 'CU-01', columns_json: ['updated_at'], filters_json: {} }],
    ]);
    const preferenceReads: unknown[] = [];
    const preferenceWrites: Array<Record<string, unknown>> = [];
    vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
      // Như API thật: chỉ GET là đọc, chỉ PUT là lưu.
      if (reqPath === '/me/preferences' && method === 'PUT') {
        const body = opts?.body as Record<string, unknown>;
        preferenceWrites.push(body);
        saved.set(body['screen_code'], body);
        return Promise.resolve(body);
      }
      if (reqPath === '/me/preferences') {
        const code = opts?.query?.['screen_code'];
        preferenceReads.push({ method, path: reqPath, screen_code: code });
        if (method !== 'GET') {
          return Promise.reject(new Error('Phương thức tùy chọn ngoài dự kiến'));
        }
        return Promise.resolve(
          saved.get(code) ?? { screen_code: code, columns_json: null, filters_json: null },
        );
      }
      if (method === 'GET' && reqPath === '/stations') {
        return Promise.resolve([STATION_A]);
      }
      if (method === 'GET' && reqPath === '/teams') {
        return Promise.resolve([makeTeam()]);
      }
      return Promise.reject(new Error('Unexpected request'));
    });
    const openPage = () =>
      renderTeamsPage(
        createFakeSession({ me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }) }),
        createTestQueryClient(),
      );
    const headers = () =>
      screen.queryAllByRole('columnheader', { hidden: true }).map((cell) => cell.textContent ?? '');

    const first = openPage();
    await screen.findByTestId('team-row-501');
    await waitForSafe(() => headers().length === 7, 'Chưa lưu thì phải hiện đủ cột');
    fireEvent.click(screen.getByRole('button', { name: 'Cột hiển thị' }));
    const box = await screen.findByRole('dialog');
    for (const name of ['Trưởng nhóm', 'Cập nhật lúc']) {
      fireEvent.click(await within(box).findByRole('checkbox', { name }));
    }
    fireEvent.click(within(box).getByRole('button', { name: 'Lưu tùy chọn' }));
    await waitForSafe(
      () => preferenceWrites.length === 1 && screen.queryByRole('dialog') === null,
      'Phải lưu xong',
    );
    expectSafeEqual(
      preferenceWrites[0],
      {
        screen_code: 'AD-06',
        columns_json: ['station', 'members', 'active'],
        filters_json: {},
      },
      'Phải lưu đúng cột đang chọn vào mã màn AD-06',
    );

    first.unmount();
    expectSafe(headers().length === 0, 'Màn phải được gỡ');
    const readsBefore = preferenceReads.length;
    // Bộ nhớ truy vấn mới, nên cột chỉ có thể lấy từ máy chủ.
    openPage();
    const reopened = await screen.findByTestId('team-row-501');
    await waitForSafe(() => headers().length === 5, 'Mở lại phải ẩn các cột đã bỏ');
    expectSafeEqual(
      preferenceReads.slice(readsBefore),
      [{ method: 'GET', path: '/me/preferences', screen_code: 'AD-06' }],
      'Mở lại phải đọc tùy chọn của AD-06',
    );
    expectSafeEqual(
      headers(),
      ['Tên nhóm', 'Trạm', 'Thành viên', 'Trạng thái', 'Thao tác'],
      'Mở lại phải hiện đúng các cột đã lưu',
    );
    expectSafe(
      !(reopened.textContent ?? '').includes('Trưởng Nhóm A1'),
      'Cột đã bỏ không được hiện dữ liệu',
    );
    expectSafe(preferenceWrites.length === 1, 'Mở lại không được ghi tùy chọn');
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
              conflict={null}
              partialCreatedTeam={null}
              settledTeam={makeTeam()}
              onLatestLoaded={() => {}}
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
      expectSafe(
        dialog.textContent?.includes(
          'Đang đồng bộ danh sách thành viên hiện tại của nhóm. Vui lòng đợi hoàn tất hoặc tải lại trước khi lưu.',
        ) === true,
        'An unsettled team list must show the reload warning',
      );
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
          base_version: teamA.version,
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
        base_version: teamA.version,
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

    // TanStack marks GET errors invalidated too. Clear just that flag to isolate status.
    teamsFetchMode = 'error';
    await act(async () => {
      qc.setQueryData(teamsKey, [teamA, teamB]);
      await qc.refetchQueries({ queryKey: teamsKey, exact: true });
      qc.getQueryCache().find({ queryKey: teamsKey, exact: true })!.setState({
        isInvalidated: false,
      });
    });
    expect(qc.getQueryState(teamsKey)?.status).toBe('error');
    expect(qc.getQueryState(teamsKey)?.fetchStatus).toBe('idle');
    await act(async () => {
      await capturedSubmit(makeEditPayload(openSeq1));
    });
    expect(putCalls).toBe(0);

    // Start a fetch without invalidating or leaving the previous error in cache.
    teamsFetchMode = 'deferred';
    act(() => {
      qc.setQueryData(teamsKey, [teamA, teamB]);
      void qc.refetchQueries({ queryKey: teamsKey, exact: true });
    });
    expect(qc.getQueryState(teamsKey)?.status).toBe('success');
    expect(qc.getQueryState(teamsKey)?.isInvalidated).toBe(false);
    expect(qc.getQueryState(teamsKey)?.fetchStatus).toBe('fetching');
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

      // Dialog must retain both alerts and the session retry action.
      await waitFor(() => {
        const text = dialog.textContent ?? '';
        expectSafe(
          text.includes(
            'Đã tạo nhóm "Nhóm A3 Ba Bước", nhưng chưa thêm được thành viên. Vui lòng kiểm tra lỗi và lưu lại để cập nhật thành viên.',
          ),
          'Partial create must display the saved-team notice during session recovery',
        );
        expectSafe(
          text.includes('Thao tác không phù hợp với trạng thái hiện tại.'),
          'Partial create must display the mapped PUT error during session recovery',
        );
        expectSafe(
          !text.includes('Đang đồng bộ danh sách thành viên hiện tại'),
          'A3 must not display membersNotReady during session recovery',
        );
        expectSafe(
          within(dialog).queryByRole('button', { name: 'Tải lại' }) === null,
          'A3 must not display retryReload button during session recovery',
        );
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
      let teamsGetCalls = 0;

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A, STATION_B]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          teamsGetCalls += 1;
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
      const capturedCreate = modalSpyState.latestProps!.onSubmit;
      const openSeq = modalSpyState.latestProps!.target!.openSeq;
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

      // 1) Stale create callback with SAME openSeq after partialCreatedTeam exists -> MUST be rejected (0 POST)
      await act(async () => {
        await capturedCreate({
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

      const teamsKey = teamsKeys.listTeams(3);
      const query = qc.getQueryCache().find({ queryKey: teamsKey, exact: true })!;
      const settledState = query.state;
      const unsettledCases = [
        { reason: 'id missing', state: { data: [makeTeam({ id: 780 })] } },
        { reason: 'members missing', state: { data: [{ ...createdEmpty, members: undefined }] } },
        { reason: 'error', state: { status: 'error' } },
        { reason: 'fetching', state: { fetchStatus: 'fetching' } },
        { reason: 'invalidated and idle', state: { isInvalidated: true } },
      ] as const;
      for (const { reason, state } of unsettledCases) {
        act(() => query.setState({ ...settledState, ...state }));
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
              member_ids: [103],
              base_version: createdEmpty.version,
            },
          });
        });
        expect(putCalls, reason).toBe(1);
        expect(postCalls, reason).toBe(1);
      }

      const beforeRetry = teamsGetCalls;
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Tải lại' }));
      await waitFor(() => {
        expect(teamsGetCalls).toBe(beforeRetry + 1);
        expect(
          within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        ).toBe(false);
      });
      expect(postCalls).toBe(1);
      expect(putCalls).toBe(1);
      expect(within(dialog).getByLabelText<HTMLInputElement>('KTV A1').checked).toBe(true);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
      await waitFor(() => expect(putCalls).toBe(2));
      expect(postCalls).toBe(1);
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

    it('A7: 403/404 on candidates evicts cached candidates so lead column still shows the name from GET /teams; 403/404 on teams closes open edit modal', async () => {
      const teamExternalLead = makeTeam({
        id: 505,
        station_id: STATION_A.id,
        name: 'Nhóm A7',
        lead_user_id: 102,
        lead_full_name: 'Trưởng Nhóm A2',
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

      // Tên ứng viên khác tên máy chủ trả, để biết cột đọc từ đâu.
      const candidateKey = orgKeys.listCandidates(3, { station_id: STATION_A.id });
      act(() => {
        qc.setQueryData(candidateKey, CANDIDATES_A);
      });
      selectMantineOption(screen.getByRole('combobox', { name: 'Lọc theo trạm' }), 'Trạm Con A');
      await waitFor(() => {
        expect(within(screen.getByTestId('team-row-505')).getByText('Trưởng Nhóm A2')).toBeTruthy();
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

      // Danh sách ứng viên bị từ chối không ảnh hưởng tên lấy từ GET /teams.
      expect(
        within(dialog).getByRole<HTMLInputElement>('combobox', { name: /Trưởng nhóm/ }).value,
      ).toBe('Trưởng Nhóm A2');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(within(screen.getByTestId('team-row-505')).getByText('Trưởng Nhóm A2')).toBeTruthy();
    });

    /** Lỗi như máy chủ trả: mã 404 của API đội là `NOT_FOUND`, không phải `FORBIDDEN`. */
    const teamsRefusal = (status: 403 | 404) =>
      new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'denied');
    /** Chữ của mọi khung báo lỗi trên màn, gồm cả nút thử lại nằm trong khung. */
    const alertTexts = () =>
      screen.queryAllByRole('alert').map((element) => element.textContent ?? '');
    const REFUSED_TEXTS = {
      403: ['Bạn không có quyền thực hiện thao tác này.Thử lại'],
      404: ['Không tìm thấy dữ liệu yêu cầu.Thử lại'],
    };

    it.each([403, 404] as const)(
      'A7: HTTP %i independently evicts seeded candidate and team caches and prevents stale display and writes',
      async (status) => {
        const team = makeTeam({ id: 508, name: 'Nhóm A7' });
        const denial = teamsRefusal(status);
        const candidateDenial = createDeferred<TeamCandidateDto[]>();
        let teamDenial = createDeferred<TeamDto[]>();
        let deniedTeamGets = 0;
        let denyCandidates = false;
        let denyTeams = false;
        let postCalls = 0;
        let putCalls = 0;

        vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
          if (method === 'GET' && reqPath === '/me/preferences') {
            return Promise.resolve(DEFAULT_PREF);
          }
          if (method === 'GET' && reqPath === '/stations') {
            return Promise.resolve([STATION_A]);
          }
          if (method === 'GET' && reqPath === '/teams') {
            if (denyTeams) {
              deniedTeamGets += 1;
              return teamDenial.promise;
            }
            return Promise.resolve([team]);
          }
          if (method === 'GET' && reqPath === '/teams/candidates') {
            return denyCandidates ? candidateDenial.promise : Promise.resolve(CANDIDATES_A);
          }
          if (method === 'PUT') {
            putCalls += 1;
            return Promise.resolve(team);
          }
          if (method === 'POST') {
            postCalls += 1;
            return Promise.resolve(team);
          }
          return Promise.reject(new Error('Unexpected team request'));
        });

        const session = createFakeSession({
          me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
        });
        const qc = createTestQueryClient();
        renderTeamsPage(session, qc);

        const createButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' });
        await waitFor(() => expect(createButton.disabled).toBe(false));
        fireEvent.click(createButton);
        const createDialog = await screen.findByRole('dialog');
        selectMantineOption(
          within(createDialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
          'Trạm Con A',
        );
        await within(createDialog).findByLabelText('KTV A1');
        const lead = within(createDialog).getByRole<HTMLInputElement>('combobox', {
          name: /Trưởng nhóm/,
        });
        selectMantineOption(lead, CANDIDATES_A[0]!.full_name);
        fireEvent.change(within(createDialog).getByRole('textbox', { name: /Tên nhóm/ }), {
          target: { value: 'Nhóm nháp A7' },
        });
        expectSafe(
          lead.value === CANDIDATES_A[0]!.full_name,
          'Candidate lead must be visible before denial',
        );
        const candidateKey = orgKeys.listCandidates(3, { station_id: STATION_A.id });
        expectSafe(
          qc.getQueryData(candidateKey) !== undefined,
          'Candidate cache must be seeded before denial',
        );
        denyCandidates = true;
        await act(async () => {
          const fetch = qc.refetchQueries({ queryKey: candidateKey, exact: true });
          candidateDenial.reject(denial);
          await fetch;
        });
        await waitFor(() => {
          expectSafe(
            qc.getQueryData(candidateKey) === undefined,
            'Candidate denial must evict the seeded cache',
          );
          const currentLead = within(createDialog).getByRole<HTMLInputElement>('combobox', {
            name: /Trưởng nhóm/,
          });
          expectSafe(
            currentLead.value === '',
            'Denied candidate lead name must disappear from the Select',
          );
          expectSafe(
            !(createDialog.textContent ?? '').includes(CANDIDATES_A[0]!.full_name),
            'Denied candidate name must disappear from the open dialog',
          );
        });
        expect(
          within(createDialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        ).toBe(true);
        fireEvent.submit(createDialog.querySelector('form')!);
        fireEvent.click(within(createDialog).getByRole('button', { name: 'Đóng' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

        fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm A7' }));
        await screen.findByRole('dialog');
        const capturedSubmit = modalSpyState.latestProps!.onSubmit;
        const openSeq = modalSpyState.latestProps!.target!.openSeq;
        const teamsKey = teamsKeys.listTeams(3);
        expectSafe(
          qc.getQueryData(teamsKey) !== undefined,
          'Team cache must be seeded before denial',
        );
        denyTeams = true;
        await act(async () => {
          const fetch = qc.refetchQueries({ queryKey: teamsKey, exact: true });
          teamDenial.reject(denial);
          await fetch;
        });
        await waitFor(() => {
          expectSafe(
            qc.getQueryData(teamsKey) === undefined,
            'Team denial must evict the seeded cache',
          );
          expect(screen.queryByRole('dialog')).toBeNull();
          expect(screen.queryByTestId('team-row-508')).toBeNull();
          expect(alertTexts()).toEqual(REFUSED_TEXTS[status]);
        });

        await act(async () => {
          await capturedSubmit({
            kind: 'edit',
            openSeq,
            id: team.id,
            stationId: team.station_id,
            beforeTeam: team,
            input: {
              name: team.name,
              lead_user_id: team.lead_user_id,
              active: true,
              member_ids: [103],
              base_version: team.version,
            },
          });
        });
        if (status === 403) {
          // Retrying an already denied list must still keep it empty on 404.
          teamDenial = createDeferred<TeamDto[]>();
          fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
          await waitFor(() => expect(deniedTeamGets).toBe(2));
          act(() => teamDenial.reject(teamsRefusal(404)));
          await waitFor(() => {
            expect(alertTexts()).toEqual(REFUSED_TEXTS[404]);
            expectSafe(
              qc.getQueryData(teamsKey) === undefined,
              '404 retry must keep the team cache empty',
            );
            expect(screen.queryByTestId('team-row-508')).toBeNull();
          });
        }
        expect(postCalls).toBe(0);
        expect(putCalls).toBe(0);
      },
    );

    it.each([403, 404] as const)(
      'danh sách đội nhận %i khi hộp sửa đang mở, tùy chọn cũ được áp lại trước lần dựng kế tiếp: 0 GET, bảng trống, báo đúng mã, hộp đóng; thử lại thì đúng một GET',
      async (status) => {
        const team = makeTeam();
        const denial = createDeferred<TeamDto[]>();
        const fresh = createDeferred<TeamDto[]>();
        let teamGets = 0;
        vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
          if (method === 'GET' && reqPath === '/me/preferences') {
            return Promise.resolve(DEFAULT_PREF);
          }
          if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
          if (method === 'GET' && reqPath === '/teams/candidates') {
            return Promise.resolve(CANDIDATES_A);
          }
          if (method === 'GET' && reqPath === '/teams') {
            teamGets += 1;
            return [Promise.resolve([team]), denial.promise, fresh.promise][teamGets - 1]!;
          }
          return Promise.reject(new Error('Unexpected team request'));
        });
        const session = createFakeSession({
          me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
        });
        const qc = createTestQueryClient();
        renderTeamsPage(session, qc);
        fireEvent.click(await screen.findByRole('button', { name: 'Sửa nhóm Nhóm Bảo Trì A1' }));
        await screen.findByRole('dialog');
        const teamsKey = teamsKeys.listTeams(3);
        const query = qc.getQueryCache().find({ queryKey: teamsKey, exact: true })!;
        expect(query.observers.length).toBe(1);
        const observer = query.observers[0]!;

        let atReplay: unknown;
        await act(async () => {
          void qc.refetchQueries({ queryKey: teamsKey, exact: true });
          denial.reject(teamsRefusal(status));
          for (let tick = 0; tick < 50 && qc.getQueryData(teamsKey) !== undefined; tick += 1) {
            await Promise.resolve();
          }
          // Đối chứng: danh sách vừa bị dọn, React chưa tắt truy vấn.
          const { options } = observer;
          atReplay = [qc.getQueryData(teamsKey) === undefined, options.enabled];
          observer.setOptions(options);
          await Promise.resolve();
        });
        expect(atReplay).toEqual([true, true]);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(teamGets).toBe(2);
        expect(screen.queryByTestId('team-row-501')).toBeNull();
        expect(alertTexts()).toEqual(REFUSED_TEXTS[status]);
        expectSafe(qc.getQueryData(teamsKey) === undefined, 'Danh sách đội phải rời cache');

        fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
        await waitFor(() => expect(teamGets).toBe(3));
        expect(screen.queryByTestId('team-row-501')).toBeNull();
        await act(async () => {
          fresh.resolve([team]);
          await fresh.promise;
        });
        expect(await screen.findByTestId('team-row-501')).toBeTruthy();
        expect(teamGets).toBe(3);
        expect(alertTexts()).toEqual([]);
        expect(screen.queryByRole('button', { name: 'Thử lại' })).toBeNull();
      },
    );

    it.each([403, 404] as const)(
      'hộp sửa đang mở: khóa khác nhận %i thì hộp còn nguyên; danh sách đã mở hộp nhận mã đó sau khi đổi lọc thì hộp đóng',
      async (status) => {
        const team = makeTeam();
        const denial = createDeferred<TeamDto[]>();
        let isHeld = false;
        const teamGets: unknown[] = [];
        vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
          if (method === 'GET' && reqPath === '/me/preferences') {
            return Promise.resolve(DEFAULT_PREF);
          }
          if (method === 'GET' && reqPath === '/stations') {
            return Promise.resolve([STATION_A, STATION_B]);
          }
          if (method === 'GET' && reqPath === '/teams/candidates') {
            return Promise.resolve(CANDIDATES_A);
          }
          if (method === 'GET' && reqPath === '/teams') {
            const stationId = opts?.query?.['station_id'];
            teamGets.push(stationId);
            return isHeld && stationId === undefined ? denial.promise : Promise.resolve([team]);
          }
          return Promise.reject(new Error('Unexpected team request'));
        });
        const session = createFakeSession({
          me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
        });
        const qc = createTestQueryClient();
        renderTeamsPage(session, qc);
        fireEvent.click(await screen.findByRole('button', { name: 'Sửa nhóm Nhóm Bảo Trì A1' }));
        await screen.findByRole('dialog');
        const refusal = teamsRefusal(status);
        const heard = vi.fn();
        onTestFinished(subscribeRefusals(qc, heard));

        await act(async () => {
          await qc
            .fetchQuery({ queryKey: ['khóa khác'], queryFn: () => Promise.reject(refusal) })
            .catch(() => undefined);
        });
        expect(heard).toHaveBeenCalledTimes(1);
        expect(screen.queryAllByRole('dialog').length).toBe(1);

        isHeld = true;
        act(() => {
          void qc.refetchQueries({ queryKey: teamsKeys.listTeams(3), exact: true });
        });
        selectMantineOption(
          screen.getByRole('combobox', { name: /Lọc theo trạm/, hidden: true }),
          'Trạm Con A',
        );
        await waitFor(() => expect(teamGets).toEqual([undefined, undefined, STATION_A.id]));
        expect(screen.queryAllByRole('dialog').length).toBe(1);
        await act(async () => {
          denial.reject(refusal);
          await Promise.resolve();
        });
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(heard).toHaveBeenCalledTimes(2);
        expect(teamGets).toEqual([undefined, undefined, STATION_A.id]);
      },
    );

    it('A18: candidate-only invalidation locks Save and reloads the exact candidate key while preserving the draft', async () => {
      const team = makeTeam();
      const refreshed = createDeferred<TeamCandidateDto[]>();
      let candidateGets = 0;
      let teamGets = 0;
      let writes = 0;
      let requestedStation: unknown;
      vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
        if (method === 'GET' && reqPath === '/me/preferences') return Promise.resolve(DEFAULT_PREF);
        if (method === 'GET' && reqPath === '/stations')
          return Promise.resolve([STATION_A, STATION_B]);
        if (method === 'GET' && reqPath === '/teams') {
          teamGets += 1;
          return Promise.resolve([team]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          candidateGets += 1;
          requestedStation = opts?.query?.['station_id'];
          return candidateGets === 1 ? Promise.resolve(CANDIDATES_A) : refreshed.promise;
        }
        if (method === 'POST' || method === 'PUT') {
          writes += 1;
          return Promise.resolve(team);
        }
        return Promise.reject(new Error('Unexpected team request'));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);
      fireEvent.click(await screen.findByRole('button', { name: 'Sửa nhóm Nhóm Bảo Trì A1' }));
      const dialog = await screen.findByRole('dialog');
      const name = within(dialog).getByRole<HTMLInputElement>('textbox', { name: /Tên nhóm/ });
      fireEvent.change(name, { target: { value: 'Nháp ứng viên' } });
      fireEvent.click(await within(dialog).findByLabelText('KTV A1'));
      const save = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
      await waitFor(() => expect(save.disabled).toBe(false));
      const candidateKey = orgKeys.listCandidates(3, { station_id: STATION_A.id });
      const otherCandidateKey = orgKeys.listCandidates(3, { station_id: STATION_B.id });
      qc.setQueryData(otherCandidateKey, CANDIDATES_B);
      const otherStationBefore = qc.getQueryState(otherCandidateKey);
      const teamGetsBefore = teamGets;
      act(() => {
        void qc.invalidateQueries({ queryKey: candidateKey, exact: true, refetchType: 'none' });
      });
      expect(qc.getQueryState(candidateKey)?.fetchStatus).toBe('idle');
      expect(qc.getQueryState(candidateKey)?.isInvalidated).toBe(true);
      expect(save.disabled).toBe(true);
      act(() => {
        fireEvent.submit(dialog.querySelector('form')!);
      });
      expect(writes).toBe(0);
      expect(candidateGets).toBe(1);
      expectSafe(
        !dialog.textContent?.includes('Chưa có ứng viên nào trong phạm vi trạm này.'),
        'Invalidated candidates must not be presented as a successfully loaded empty list',
      );
      expectSafe(
        dialog.textContent?.includes('Hãy tải lại danh sách ứng viên trước khi lưu.') === true,
        'Invalidated candidates must show a reload instruction',
      );

      fireEvent.click(within(dialog).getByRole('button', { name: 'Tải lại ứng viên' }));
      expect(teamGets).toBe(teamGetsBefore);
      await waitFor(() => expect(candidateGets).toBe(2));
      expect(requestedStation).toBe(STATION_A.id);
      expect(teamGets).toBe(teamGetsBefore);
      expect(writes).toBe(0);
      expectSafe(
        qc.getQueryState(otherCandidateKey) === otherStationBefore,
        'Candidate refresh must leave the other station cache unchanged',
      );
      expect(save.disabled).toBe(true);

      act(() => refreshed.resolve(CANDIDATES_A));
      await waitFor(() => expect(save.disabled).toBe(false));
      expectSafe(name.value === 'Nháp ứng viên', 'Candidate refresh must preserve the name draft');
      expect(within(dialog).getByLabelText<HTMLInputElement>('KTV A1').checked).toBe(false);
      expect(within(dialog).getByLabelText<HTMLInputElement>('KTV A2').checked).toBe(true);
      expect(candidateGets).toBe(2);
      expect(teamGets).toBe(teamGetsBefore);
      expect(writes).toBe(0);

      act(() => {
        qc.setQueryData(candidateKey, []);
      });
      await waitFor(() =>
        expectSafe(
          dialog.textContent?.includes('Chưa có ứng viên nào trong phạm vi trạm này.') === true,
          'A settled empty candidate list must show the empty state',
        ),
      );
      expect(within(dialog).queryByRole('button', { name: 'Tải lại ứng viên' })).toBeNull();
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

    // Riêng việc dựng 501 ô chọn đã chiếm gần nửa thời gian ca. Trên CI ca này mất 4 đến 5,2 giây,
    // sát hạn mặc định 5 giây, nên có hạn riêng. Không giảm số thành viên: 501 là ngưỡng cần kiểm.
    it('A15: existing team with 501 members must reduce its selection before PUT', async () => {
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
        expectSafe(
          dialog.textContent?.includes('Một nhóm chỉ được chọn tối đa 500 thành viên.') === true,
          'Existing team must display the 501-member limit error',
        );
      });
      // Tìm theo vai trò phải duyệt cả 501 dòng, nên chỉ tìm nút Lưu một lần, ngoài vòng chờ.
      const save = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
      expect(save.disabled).toBe(true);
      fireEvent.submit(dialog.querySelector('form')!);
      expect(putCalls).toBe(0);

      // Uncheck 1 member (down to 500) -> error disappears, Save unlocks and sends PUT
      fireEvent.click(within(dialog).getByLabelText('KTV 500'));
      await waitFor(() => {
        expectSafe(
          !dialog.textContent?.includes('Một nhóm chỉ được chọn tối đa 500 thành viên.'),
          'Reducing existing team membership to 500 must remove the limit error',
        );
        expect(save.disabled).toBe(false);
      });
      fireEvent.click(save);
      await waitFor(() => {
        expect(putCalls).toBe(1);
      });
    }, 15_000);

    describe.each([
      [390, 844],
      [360, 740],
    ])('B1 mobile %ix%i', (width) => {
      beforeEach(() => {
        media?.restore();
        media = mockMediaWidth(width / 16);
      });

      const longName = 'A'.repeat(200);

      async function checkNotice(root: HTMLElement, message: string) {
        await waitFor(() => {
          const notice = Array.from(
            root.querySelectorAll<HTMLSpanElement>('[role="alert"] span, [role="status"] span'),
          ).find((span) => span.textContent?.includes(message));
          expectSafe(
            notice?.textContent?.includes(longName) === true,
            'B1: the specific notice must contain the complete team name',
          );
          expectSafe(
            notice?.style.overflowWrap === 'anywhere',
            'B1: the span containing this notice must wrap anywhere',
          );
        });
      }

      async function createWithFailure(
        failure: 'reload' | 'session' | 'members' | 'members-session',
      ) {
        const partial = failure === 'members' || failure === 'members-session';
        const me = makeMe({ id: 3, permissions: ['team.view', 'team.manage'] });
        const team = makeTeam({ name: longName, lead_user_id: me.id, members: [] });
        const candidates: TeamCandidateDto[] = [
          {
            id: me.id,
            username: 'me.lead',
            full_name: 'Chính Tôi',
            roles: ['TEAM_LEAD'],
            team_id: null,
          },
          ...CANDIDATES_A,
        ];
        let created = false;
        let puts = 0;
        let refreshes = 0;
        let reloads = 0;
        const retryList = createDeferred<TeamDto[]>();
        vi.spyOn(http, 'request').mockImplementation(async (method, path) => {
          if (method === 'GET' && path === '/me/preferences') return DEFAULT_PREF;
          if (method === 'GET' && path === '/stations') return [STATION_A];
          if (method === 'GET' && path === '/teams/candidates') return candidates;
          if (method === 'GET' && path === '/teams') {
            if (!created) return [];
            reloads += 1;
            if (failure === 'reload') {
              if (reloads === 1) throw new ApiRequestError(500, 'INTERNAL_ERROR', 'reload failed');
              return retryList.promise;
            }
            return [team];
          }
          if (method === 'POST' && path === '/teams') {
            created = true;
            return team;
          }
          if (method === 'PUT' && path === '/teams/501') {
            puts += 1;
            if (puts === 1)
              throw new ApiRequestError(409, 'CONFLICT', 'conflict', { user_id: 103 });
            return team;
          }
          throw new Error('Unexpected B1 request');
        });
        const session = createFakeSession({
          me,
          refreshSession: () => {
            refreshes += 1;
            if (refreshes === 1 && (failure === 'session' || failure === 'members-session')) {
              return Promise.reject(new ApiRequestError(503, 'NETWORK', 'offline'));
            }
            return Promise.resolve(me);
          },
        });
        renderTeamsPage(session, createTestQueryClient());
        const create = await screen.findByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' });
        await waitFor(() => expectSafe(!create.disabled, 'B1: create must be enabled'));
        fireEvent.click(create);
        const dialog = await screen.findByRole('dialog');
        const form = within(dialog);
        selectMantineOption(form.getByRole('combobox', { name: /Trạm dịch vụ/ }), 'Trạm Con A');
        fireEvent.change(form.getByRole('textbox', { name: /Tên nhóm/ }), {
          target: { value: longName },
        });
        const member = await form.findByLabelText('KTV A1');
        selectMantineOption(form.getByRole('combobox', { name: /Trưởng nhóm/ }), 'Chính Tôi');
        if (partial) fireEvent.click(member);
        fireEvent.click(form.getByRole('button', { name: 'Lưu' }));
        return { dialog, team, retryList, counts: () => ({ puts, refreshes, reloads }) };
      }

      const sessionMessage = `Đã lưu nhóm "${longName}", nhưng chưa cập nhật được phiên làm việc.`;

      it('B1: page wraps the saved team name after session failure', async () => {
        const { counts } = await createWithFailure('session');
        await checkNotice(document.body, sessionMessage);
        fireEvent.click(screen.getByRole('button', { name: 'Thử lại cập nhật phiên' }));
        await waitFor(() =>
          expectSafe(counts().refreshes === 2, 'B1: retry must refresh the session'),
        );
      });

      it('B1: page wraps the saved team name after reload failure', async () => {
        const { counts, retryList, team } = await createWithFailure('reload');
        await checkNotice(
          document.body,
          `Đã lưu nhóm "${longName}", nhưng chưa tải lại được danh sách nhóm.`,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
        await waitFor(() => expectSafe(counts().reloads === 2, 'B1: retry must reload the list'));
        act(() => {
          retryList.resolve([team]);
        });
        await screen.findByTestId('team-row-501');
      });

      it('B1: dialog wraps the created team name after member conflict', async () => {
        const { dialog, counts } = await createWithFailure('members');
        await checkNotice(dialog, `Đã tạo nhóm "${longName}", nhưng chưa thêm được thành viên.`);
        const form = within(dialog);
        const save = form.getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
        await waitFor(() => expectSafe(!save.disabled, 'B1: save must unlock after reload'));
        fireEvent.click(form.getByLabelText('KTV A1'));
        fireEvent.click(save);
        await waitFor(() =>
          expectSafe(counts().puts === 2, 'B1: save must retry the member update'),
        );
      });

      it('B1: dialog wraps the saved team name after session failure', async () => {
        const { dialog, counts } = await createWithFailure('members-session');
        await checkNotice(dialog, sessionMessage);
        const form = within(dialog);
        fireEvent.click(form.getByRole('button', { name: 'Thử lại cập nhật phiên' }));
        await waitFor(() =>
          expectSafe(
            counts().refreshes === 2 &&
              !form.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
            'B1: in-dialog session retry must unlock save',
          ),
        );
      });
      it('B1: notice banners wrap 200-char unbroken team name with overflow-wrap anywhere', async () => {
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
        await checkNotice(document.body, `Đã lưu nhóm "${longName}".`);
        const noticeSpan = statusBanner.querySelector('span');
        expect(noticeSpan?.style.overflowWrap).toBe('anywhere');
      });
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

  describe('Record version conflicts (#134, T10-10..T10-19)', () => {
    const dialogAlerts = (dialog: HTMLElement) =>
      Array.from(dialog.querySelectorAll<HTMLElement>('[role="alert"], [role="status"]'));

    const THIRD_LEAD_CANDIDATE: TeamCandidateDto = {
      id: 105,
      username: 'lead.a3',
      full_name: 'Trưởng Nhóm A3',
      roles: ['TEAM_LEAD'],
      team_id: null,
    };

    const CANDIDATES_WITH_THREE_LEADS: TeamCandidateDto[] = [
      CANDIDATES_A[0]!,
      CANDIDATES_A[1]!,
      THIRD_LEAD_CANDIDATE,
      ...CANDIDATES_A.slice(2),
    ];

    const CANDIDATES_A_IDS: readonly number[] = [101, 102, 103, 104, 199];
    const CANDIDATES_THREE_LEADS_IDS: readonly number[] = [101, 102, 105, 103, 104, 199];

    interface TeamDraftSnapshot {
      name: string;
      lead: string;
      candidateIds: readonly number[];
      checkedMemberIds: readonly number[];
      active: boolean;
    }

    const resolveCheckboxCandidateId = (
      checkbox: HTMLInputElement,
      candidates: readonly TeamCandidateDto[],
    ): number => {
      const labelEl = checkbox.id
        ? checkbox.ownerDocument.querySelector(`label[for="${checkbox.id}"]`)
        : null;
      const labelText = (labelEl?.textContent ?? '').trim();
      const matched = candidates.find(
        (candidate) =>
          labelText === candidate.full_name ||
          labelText === `${candidate.full_name} (Đang thuộc nhóm khác)`,
      );
      expectSafe(matched !== undefined, 'Every rendered member checkbox must match a candidate');
      return matched!.id;
    };

    const readTeamDraft = (
      dialog: HTMLElement,
      candidates: readonly TeamCandidateDto[] = CANDIDATES_WITH_THREE_LEADS,
    ): TeamDraftSnapshot => {
      const membersList = within(dialog).getByTestId('team-members-list');
      const checkboxes = within(membersList).getAllByRole<HTMLInputElement>('checkbox');
      const candidateIds = checkboxes.map((cb) => resolveCheckboxCandidateId(cb, candidates));
      expectSafe(
        new Set(candidateIds).size === candidateIds.length,
        'Rendered member checkboxes must not contain duplicates',
      );
      const checkedMemberIds = checkboxes
        .filter((cb) => cb.checked)
        .map((cb) => resolveCheckboxCandidateId(cb, candidates));
      return {
        name: within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/).value,
        lead: within(dialog).getByRole<HTMLInputElement>('combobox', { name: /Trưởng nhóm/ }).value,
        candidateIds,
        checkedMemberIds,
        active: within(dialog).getByLabelText<HTMLInputElement>('Đang hoạt động').checked,
      };
    };

    const expectTeamDraft = (
      dialog: HTMLElement,
      expected: TeamDraftSnapshot,
      fixedMessage: string,
    ): void => {
      const actual = readTeamDraft(dialog);
      expectSafe(
        actual.name === expected.name &&
          actual.lead === expected.lead &&
          actual.active === expected.active,
        fixedMessage,
      );
      expectExactIdSet(actual.candidateIds, expected.candidateIds, fixedMessage);
      expectExactIdSet(actual.checkedMemberIds, expected.checkedMemberIds, fixedMessage);
    };

    const takeSingleNewDeferred = <T,>(
      list: readonly T[],
      beforeCount: number,
      fixedMessage: string,
    ): T => {
      expectSafe(list.length === beforeCount + 1, fixedMessage);
      return list[beforeCount]!;
    };

    const expectNoCandidateNamesOnScreen = (label: string) => {
      const screenText = document.body.textContent ?? '';
      for (const candidate of CANDIDATES_WITH_THREE_LEADS) {
        expectSafe(!screenText.includes(candidate.full_name), label);
      }
    };

    it('T10-10: background list reload to version 2 while edit modal opened at version 1 still sends base_version 1', async () => {
      const teamV1 = makeTeam({
        id: 501,
        name: 'Nhóm Gốc V1',
        lead_user_id: 101,
        lead_full_name: 'Trưởng Nhóm A1',
        active: true,
        members: [{ id: 103, full_name: 'KTV A1' }],
        version: 1,
      });
      const teamV2 = makeTeam({
        ...teamV1,
        name: 'Nhóm Từ Nền V2',
        members: [
          { id: 103, full_name: 'KTV A1' },
          { id: 104, full_name: 'KTV A2' },
        ],
        version: 2,
      });
      let teamsGetCount = 0;
      const putBodies: Array<Record<string, unknown>> = [];

      vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          teamsGetCount += 1;
          return Promise.resolve([teamsGetCount === 1 ? teamV1 : teamV2]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          return Promise.resolve(CANDIDATES_A);
        }
        if (method === 'PUT' && reqPath === '/teams/501') {
          putBodies.push(opts?.body as Record<string, unknown>);
          return Promise.resolve({ ...teamV1, name: 'Nhóm Sửa V1', version: 2 });
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await screen.findByTestId('team-row-501');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm Gốc V1' }));
      const dialog = await screen.findByRole('dialog');
      await within(dialog).findByLabelText('KTV A1');

      act(() => {
        void qc.invalidateQueries({ queryKey: teamsKeys.listTeams(3) });
      });
      await waitForSafe(() => teamsGetCount === 2, 'T10-10 background GET must complete');
      await waitForSafe(
        () => !within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        'T10-10 Save button must be enabled after background reload',
      );

      fireEvent.change(within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/), {
        target: { value: 'Nhóm Sửa V1' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await waitForSafe(() => putBodies.length === 1, 'T10-10 PUT must be sent once');
      expect(putBodies[0]).toStrictEqual({
        name: 'Nhóm Sửa V1',
        lead_user_id: 101,
        active: true,
        member_ids: [103],
        base_version: 1,
      });
    });

    it('T10-11 (M6, M7): STALE_VERSION where user actually edits all 4 fields (distinct from both base & server, both active directions) keeps full draft across 3 milestones, blocks direct submit when ready, and saves v2', async () => {
      // Round 1 (active: base=true, user toggles to false, server v2=true -> Load latest flips false -> true).
      const team1V1 = makeTeam({
        id: 501,
        name: 'Nhóm 1 Bản Gốc',
        lead_user_id: 101,
        lead_full_name: CANDIDATES_A[0]!.full_name,
        active: true,
        members: [{ id: 103, full_name: 'KTV A1' }],
        version: 1,
      });
      const team1V2 = makeTeam({
        id: 501,
        name: 'Nhóm 1 Bản 2 Máy Chủ',
        lead_user_id: 102,
        lead_full_name: CANDIDATES_A[1]!.full_name,
        active: true,
        members: [{ id: 104, full_name: 'KTV A2' }],
        version: 2,
      });
      // Round 2 (active: base=false, user toggles to true, server v2=false -> Load latest flips true -> false).
      const team2V1 = makeTeam({
        id: 502,
        name: 'Nhóm 2 Bản Gốc',
        lead_user_id: 102,
        lead_full_name: CANDIDATES_A[1]!.full_name,
        active: false,
        members: [{ id: 104, full_name: 'KTV A2' }],
        version: 1,
      });
      const team2V2 = makeTeam({
        id: 502,
        name: 'Nhóm 2 Bản 2 Máy Chủ',
        lead_user_id: 101,
        lead_full_name: CANDIDATES_A[0]!.full_name,
        active: false,
        members: [{ id: 199, full_name: 'KTV Chung AB' }],
        version: 2,
      });

      const requests: Array<{ method: string; path: string }> = [];
      let teamsGetCount = 0;
      const reloadDeferred1 = createDeferred<TeamDto[]>();
      const reloadDeferred2 = createDeferred<TeamDto[]>();
      const putBodies: Array<{ path: string; body: Record<string, unknown> }> = [];
      let team1State = team1V1;
      let team2State = team2V1;

      vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
        requests.push({ method, path: reqPath });
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          teamsGetCount += 1;
          if (teamsGetCount === 1) {
            return Promise.resolve([team1State, team2State]);
          }
          if (teamsGetCount === 2) {
            return reloadDeferred1.promise;
          }
          if (teamsGetCount === 3) {
            return Promise.resolve([team1State, team2State]);
          }
          if (teamsGetCount === 4) {
            return reloadDeferred2.promise;
          }
          return Promise.resolve([team1State, team2State]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          return Promise.resolve(CANDIDATES_WITH_THREE_LEADS);
        }
        if (method === 'PUT' && reqPath === '/teams/501') {
          const body = opts?.body as Record<string, unknown>;
          putBodies.push({ path: reqPath, body });
          if (putBodies.filter((p) => p.path === '/teams/501').length === 1) {
            return Promise.reject(
              new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
            );
          }
          team1State = {
            ...team1V2,
            name: String(body['name']),
            active: Boolean(body['active']),
            version: 3,
          };
          return Promise.resolve(team1State);
        }
        if (method === 'PUT' && reqPath === '/teams/502') {
          const body = opts?.body as Record<string, unknown>;
          putBodies.push({ path: reqPath, body });
          if (putBodies.filter((p) => p.path === '/teams/502').length === 1) {
            return Promise.reject(
              new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
            );
          }
          team2State = {
            ...team2V2,
            name: String(body['name']),
            active: Boolean(body['active']),
            version: 3,
          };
          return Promise.resolve(team2State);
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await screen.findByTestId('team-row-501');

      // --- Round 1: User actually edits ALL 4 fields (lead -> 105, active -> false, members -> [103, 199], name -> draft) ---
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm 1 Bản Gốc' }));
      const dialog1 = await screen.findByRole('dialog');
      await within(dialog1).findByLabelText('KTV A1');

      const nameInput1 = within(dialog1).getByLabelText<HTMLInputElement>(/Tên nhóm/);
      const leadInput1 = within(dialog1).getByRole<HTMLInputElement>('combobox', {
        name: /Trưởng nhóm/,
      });
      const activeBox1 = within(dialog1).getByLabelText<HTMLInputElement>('Đang hoạt động');
      const saveBtn1 = within(dialog1).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });

      fireEvent.change(nameInput1, { target: { value: 'Nháp 4 Ô Vòng 1' } });
      selectMantineOption(leadInput1, THIRD_LEAD_CANDIDATE.full_name);
      fireEvent.click(within(dialog1).getByLabelText('KTV Chung AB')); // [103, 199]
      fireEvent.click(activeBox1); // true -> false

      const round1Draft: TeamDraftSnapshot = {
        name: 'Nháp 4 Ô Vòng 1',
        lead: THIRD_LEAD_CANDIDATE.full_name,
        candidateIds: CANDIDATES_THREE_LEADS_IDS,
        checkedMemberIds: [103, 199],
        active: false,
      };
      expectTeamDraft(dialog1, round1Draft, 'T10-11 R1 before submit');

      const getsBeforeSave1 = teamsGetCount;
      fireEvent.click(saveBtn1);

      // Milestone 1: GET pending -> all 4 edited fields intact (not reset to base!), Save & Load latest disabled, 1 alert.
      const loadLatestBtn1 = await within(dialog1).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      expectSafe(
        loadLatestBtn1.disabled,
        'T10-11 R1 M1 Load latest must be disabled while pending',
      );
      expectSafe(saveBtn1.disabled, 'T10-11 R1 M1 Save must be disabled while pending');
      expectSafe(dialogAlerts(dialog1).length === 1, 'T10-11 R1 M1 must render exactly 1 alert');
      expectSafe(
        !(dialog1.textContent ?? '').includes('Đang đồng bộ danh sách thành viên hiện tại'),
        'T10-11 R1 M1 must not show membersNotReady',
      );
      expectTeamDraft(dialog1, round1Draft, 'T10-11 R1 M1 GET pending');

      // Inputs stay editable while in conflict.
      expectSafe(!nameInput1.disabled, 'T10-11 R1 name input must stay editable in conflict');
      fireEvent.change(nameInput1, { target: { value: 'Nháp 4 Ô Vòng 1 Sửa Thêm' } });
      const round1DraftEdited: TeamDraftSnapshot = {
        ...round1Draft,
        name: 'Nháp 4 Ô Vòng 1 Sửa Thêm',
      };

      // Milestone 2: GET resolved, BEFORE clicking Load latest -> all 4 edited fields STILL intact!
      team1State = team1V2;
      act(() => reloadDeferred1.resolve([team1V2, team2V1]));
      await waitForSafe(
        () => !loadLatestBtn1.disabled,
        'T10-11 R1 M2 Load latest must enable once GET settles',
      );
      expectSafe(teamsGetCount - getsBeforeSave1 === 1, 'T10-11 R1 M2 must trigger exactly 1 GET');
      expectSafe(
        saveBtn1.disabled,
        'T10-11 R1 M2 Save must remain disabled before clicking Load latest',
      );
      expectTeamDraft(dialog1, round1DraftEdited, 'T10-11 R1 M2 GET settled before click');

      // M7: Direct onSubmit while latest IS READY -> 0 extra PUT!
      const capturedSubmit = modalSpyState.latestProps!.onSubmit;
      const openSeq = modalSpyState.latestProps!.target!.openSeq;
      await act(async () => {
        await capturedSubmit({
          kind: 'edit',
          openSeq,
          id: 501,
          stationId: STATION_A.id,
          beforeTeam: team1V1,
          input: {
            name: 'Bị Chặn Khi Đã Có Bản Mới',
            lead_user_id: 101,
            active: true,
            member_ids: [103],
            base_version: 1,
          },
        });
      });
      expectSafe(
        putBodies.length === 1,
        'M7 direct edit submit when latest is ready must send 0 PUT',
      );

      // Milestone 3: Click "Tải bản mới" -> all 4 fields match team1V2 (active false -> true!), alert gone, Save enabled.
      fireEvent.click(loadLatestBtn1);
      await waitForSafe(
        () => within(dialog1).queryByRole('button', { name: 'Tải bản mới' }) === null,
        'T10-11 R1 M3 ConflictAlert must disappear after Load latest',
      );
      expectTeamDraft(
        dialog1,
        {
          name: 'Nhóm 1 Bản 2 Máy Chủ',
          lead: CANDIDATES_A[1]!.full_name,
          candidateIds: CANDIDATES_THREE_LEADS_IDS,
          checkedMemberIds: [104],
          active: true,
        },
        'T10-11 R1 M3 after Load latest',
      );
      expectSafe(!saveBtn1.disabled, 'T10-11 R1 M3 Save must re-enable after Load latest');

      fireEvent.change(nameInput1, { target: { value: 'Nhóm 1 Bản 2 Đã Lưu' } });
      fireEvent.click(saveBtn1);
      await waitForSafe(
        () => screen.queryByRole('dialog') === null,
        'T10-11 R1 saves v2 and closes',
      );
      expect(putBodies[1]?.body).toStrictEqual({
        name: 'Nhóm 1 Bản 2 Đã Lưu',
        lead_user_id: 102,
        active: true,
        member_ids: [104],
        base_version: 2,
      });

      // Wait for post-save list reload to settle before Round 2.
      await waitForSafe(
        () =>
          !screen.getByRole<HTMLButtonElement>('button', { name: 'Sửa nhóm Nhóm 2 Bản Gốc' })
            .disabled,
        'T10-11 R2 edit button unlocked after R1 reload',
      );

      // --- Round 2 (opposite active direction: base=false, user toggles to true, server v2=false -> Load latest flips true -> false!) ---
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm 2 Bản Gốc' }));
      const dialog2 = await screen.findByRole('dialog');
      await within(dialog2).findByLabelText('KTV A1');

      const nameInput2 = within(dialog2).getByLabelText<HTMLInputElement>(/Tên nhóm/);
      const leadInput2 = within(dialog2).getByRole<HTMLInputElement>('combobox', {
        name: /Trưởng nhóm/,
      });
      const activeBox2 = within(dialog2).getByLabelText<HTMLInputElement>('Đang hoạt động');
      const saveBtn2 = within(dialog2).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });

      fireEvent.change(nameInput2, { target: { value: 'Nháp 4 Ô Vòng 2' } });
      selectMantineOption(leadInput2, THIRD_LEAD_CANDIDATE.full_name);
      fireEvent.click(within(dialog2).getByLabelText('KTV A1')); // add 103
      fireEvent.click(within(dialog2).getByLabelText('KTV A2')); // remove 104 -> [103]
      fireEvent.click(activeBox2); // false -> true

      const round2Draft: TeamDraftSnapshot = {
        name: 'Nháp 4 Ô Vòng 2',
        lead: THIRD_LEAD_CANDIDATE.full_name,
        candidateIds: CANDIDATES_THREE_LEADS_IDS,
        checkedMemberIds: [103],
        active: true,
      };
      expectTeamDraft(dialog2, round2Draft, 'T10-11 R2 before submit');

      const getsBeforeSave2 = teamsGetCount;
      fireEvent.click(saveBtn2);

      // R2 Milestone 1: GET pending -> all 4 edited fields intact!
      const loadLatestBtn2 = await within(dialog2).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      expectSafe(loadLatestBtn2.disabled, 'T10-11 R2 M1 Load latest disabled while pending');
      expectSafe(saveBtn2.disabled, 'T10-11 R2 M1 Save disabled while pending');
      expectTeamDraft(dialog2, round2Draft, 'T10-11 R2 M1 GET pending');

      // R2 Milestone 2: GET resolved, BEFORE clicking Load latest -> all 4 edited fields STILL intact!
      team2State = team2V2;
      act(() => reloadDeferred2.resolve([team1State, team2V2]));
      await waitForSafe(
        () => !loadLatestBtn2.disabled,
        'T10-11 R2 M2 Load latest enabled after GET settles',
      );
      expectSafe(teamsGetCount - getsBeforeSave2 === 1, 'T10-11 R2 M2 triggers exactly 1 GET');
      expectTeamDraft(dialog2, round2Draft, 'T10-11 R2 M2 GET settled before click');

      // R2 Milestone 3: Click "Tải bản mới" -> all 4 fields match team2V2 (active flips true -> false!).
      fireEvent.click(loadLatestBtn2);
      await waitForSafe(
        () => within(dialog2).queryByRole('button', { name: 'Tải bản mới' }) === null,
        'T10-11 R2 M3 ConflictAlert clears',
      );
      expectTeamDraft(
        dialog2,
        {
          name: 'Nhóm 2 Bản 2 Máy Chủ',
          lead: CANDIDATES_A[0]!.full_name,
          candidateIds: CANDIDATES_THREE_LEADS_IDS,
          checkedMemberIds: [199],
          active: false,
        },
        'T10-11 R2 M3 after Load latest',
      );

      fireEvent.change(nameInput2, { target: { value: 'Nhóm 2 Bản 2 Đã Lưu' } });
      fireEvent.click(saveBtn2);
      await waitForSafe(
        () => screen.queryByRole('dialog') === null,
        'T10-11 R2 saves v2 and closes',
      );
      expect(putBodies[3]?.body).toStrictEqual({
        name: 'Nhóm 2 Bản 2 Đã Lưu',
        lead_user_id: 101,
        active: false,
        member_ids: [199],
        base_version: 2,
      });
      expectSafe(
        requests.filter((r) => r.method === 'POST').length === 0,
        'T10-11 must never send POST',
      );
    });

    it('T10-11b (M6 double conflict): consecutive STALE_VERSION v1 -> 409 -> load v2 -> edit -> 409 -> load v3 -> save sends base_version 3 on the same modal open', async () => {
      const teamV1 = makeTeam({
        id: 501,
        name: 'Nhóm Chuỗi V1',
        lead_user_id: 101,
        lead_full_name: CANDIDATES_A[0]!.full_name,
        active: true,
        members: [{ id: 103, full_name: 'KTV A1' }],
        version: 1,
      });
      const teamV2 = makeTeam({
        id: 501,
        name: 'Nhóm Chuỗi V2 Máy Chủ',
        lead_user_id: 102,
        lead_full_name: CANDIDATES_A[1]!.full_name,
        active: false,
        members: [{ id: 104, full_name: 'KTV A2' }],
        version: 2,
      });
      const teamV3 = makeTeam({
        id: 501,
        name: 'Nhóm Chuỗi V3 Máy Chủ',
        lead_user_id: 101,
        lead_full_name: CANDIDATES_A[0]!.full_name,
        active: true,
        members: [{ id: 103, full_name: 'KTV A1' }],
        version: 3,
      });

      const reloadDeferred1 = createDeferred<TeamDto[]>();
      const reloadDeferred2 = createDeferred<TeamDto[]>();
      let teamsGetCount = 0;
      const putBodies: Array<Record<string, unknown>> = [];

      vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
        if (method === 'GET' && reqPath === '/me/preferences') return Promise.resolve(DEFAULT_PREF);
        if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
        if (method === 'GET' && reqPath === '/teams') {
          teamsGetCount += 1;
          if (teamsGetCount === 1) return Promise.resolve([teamV1]);
          if (teamsGetCount === 2) return reloadDeferred1.promise;
          if (teamsGetCount === 3) return reloadDeferred2.promise;
          return Promise.resolve([{ ...teamV3, name: 'Nhóm Chuỗi V3 Đã Lưu', version: 4 }]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          return Promise.resolve(CANDIDATES_WITH_THREE_LEADS);
        }
        if (method === 'PUT' && reqPath === '/teams/501') {
          const body = opts?.body as Record<string, unknown>;
          putBodies.push(body);
          if (putBodies.length === 1) {
            return Promise.reject(
              new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
            );
          }
          if (putBodies.length === 2) {
            return Promise.reject(
              new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 3 }),
            );
          }
          return Promise.resolve({
            ...teamV3,
            name: String(body['name']),
            active: Boolean(body['active']),
            version: 4,
          });
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await screen.findByTestId('team-row-501');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm Chuỗi V1' }));
      const dialog = await screen.findByRole('dialog');
      await within(dialog).findByLabelText('KTV A1');

      const nameInput = within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/);
      const leadInput = within(dialog).getByRole<HTMLInputElement>('combobox', {
        name: /Trưởng nhóm/,
      });
      const saveBtn = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });

      // Conflict #1: v1 (lead 101, [103], active true) -> draft1 (lead 105, [103,199], active true) -> PUT v1 -> 409 -> load v2 (lead 102, [104], active false).
      fireEvent.change(nameInput, { target: { value: 'Nháp Chuỗi Lần 1' } });
      selectMantineOption(leadInput, THIRD_LEAD_CANDIDATE.full_name);
      fireEvent.click(within(dialog).getByLabelText('KTV Chung AB'));
      const draft1: TeamDraftSnapshot = {
        name: 'Nháp Chuỗi Lần 1',
        lead: THIRD_LEAD_CANDIDATE.full_name,
        candidateIds: CANDIDATES_THREE_LEADS_IDS,
        checkedMemberIds: [103, 199],
        active: true,
      };
      expectTeamDraft(dialog, draft1, 'T10-11b draft1 before PUT #1');

      fireEvent.click(saveBtn);
      const loadBtn1 = await within(dialog).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      expectTeamDraft(dialog, draft1, 'T10-11b draft1 while GET #2 pending');

      act(() => reloadDeferred1.resolve([teamV2]));
      await waitForSafe(() => !loadBtn1.disabled, 'T10-11b loadBtn1 enabled');
      fireEvent.click(loadBtn1);
      await waitForSafe(
        () => within(dialog).queryByRole('button', { name: 'Tải bản mới' }) === null,
        'T10-11b conflict #1 cleared after loading v2',
      );
      expectTeamDraft(
        dialog,
        {
          name: 'Nhóm Chuỗi V2 Máy Chủ',
          lead: CANDIDATES_A[1]!.full_name,
          candidateIds: CANDIDATES_THREE_LEADS_IDS,
          checkedMemberIds: [104],
          active: false,
        },
        'T10-11b after loading v2',
      );

      // Conflict #2 on SAME modal open: edit v2 -> draft2 (lead 105, [104,199], active false) -> PUT v2 -> 409 -> load v3 (lead 101, [103], active true).
      fireEvent.change(nameInput, { target: { value: 'Nháp Chuỗi Lần 2' } });
      selectMantineOption(leadInput, THIRD_LEAD_CANDIDATE.full_name);
      fireEvent.click(within(dialog).getByLabelText('KTV Chung AB'));
      const draft2: TeamDraftSnapshot = {
        name: 'Nháp Chuỗi Lần 2',
        lead: THIRD_LEAD_CANDIDATE.full_name,
        candidateIds: CANDIDATES_THREE_LEADS_IDS,
        checkedMemberIds: [104, 199],
        active: false,
      };
      expectTeamDraft(dialog, draft2, 'T10-11b draft2 before PUT #2');

      fireEvent.click(saveBtn);
      const loadBtn2 = await within(dialog).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      expectTeamDraft(dialog, draft2, 'T10-11b draft2 while GET #3 pending');

      act(() => reloadDeferred2.resolve([teamV3]));
      await waitForSafe(() => !loadBtn2.disabled, 'T10-11b loadBtn2 enabled');
      fireEvent.click(loadBtn2);
      await waitForSafe(
        () => within(dialog).queryByRole('button', { name: 'Tải bản mới' }) === null,
        'T10-11b conflict #2 cleared after loading v3',
      );
      expectTeamDraft(
        dialog,
        {
          name: 'Nhóm Chuỗi V3 Máy Chủ',
          lead: CANDIDATES_A[0]!.full_name,
          candidateIds: CANDIDATES_THREE_LEADS_IDS,
          checkedMemberIds: [103],
          active: true,
        },
        'T10-11b after loading v3',
      );

      // Final Save sends base_version: 3 and full v3 payload!
      fireEvent.change(nameInput, { target: { value: 'Nhóm Chuỗi V3 Đã Lưu' } });
      fireEvent.click(saveBtn);
      await waitForSafe(
        () => screen.queryByRole('dialog') === null,
        'T10-11b final save closes modal',
      );

      expect(putBodies).toStrictEqual([
        {
          name: 'Nháp Chuỗi Lần 1',
          lead_user_id: 105,
          active: true,
          member_ids: [103, 199],
          base_version: 1,
        },
        {
          name: 'Nháp Chuỗi Lần 2',
          lead_user_id: 105,
          active: false,
          member_ids: [104, 199],
          base_version: 2,
        },
        {
          name: 'Nhóm Chuỗi V3 Đã Lưu',
          lead_user_id: 101,
          active: true,
          member_ids: [103],
          base_version: 3,
        },
      ]);
    });

    it('T10-11 (M6 field error): Load latest clears visible nameRequiredError in TeamFormModal', async () => {
      const teamV1 = makeTeam({ id: 501, name: 'Nhóm Lỗi Ô', version: 1 });
      const teamV2 = makeTeam({
        id: 501,
        name: 'Nhóm Bản Mới',
        lead_user_id: 102,
        lead_full_name: CANDIDATES_A[1]!.full_name,
        active: false,
        members: [{ id: 104, full_name: 'KTV A2' }],
        version: 2,
      });

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        if (method === 'GET' && reqPath === '/teams/candidates') {
          return Promise.resolve(CANDIDATES_A);
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      const target = {
        kind: 'edit' as const,
        teamId: 501,
        openSeq: 1,
        listQueryKey: teamsKeys.listTeams(3),
      };
      const Wrapper = session.createWrapper(qc);
      const makeUi = (conflict: TeamFormModalProps['conflict']) => (
        <I18nextProvider i18n={i18n}>
          <MantineProvider env="test" theme={vpmTheme}>
            <Wrapper>
              <TeamFormModal
                opened
                target={target}
                stations={[STATION_A]}
                canManageTeams
                sessionReady
                userId={3}
                isSubmitting={false}
                syncPhase="idle"
                submitError={null}
                conflict={conflict}
                partialCreatedTeam={null}
                settledTeam={teamV1}
                onLatestLoaded={() => {}}
                onClose={() => {}}
                onSubmit={() => {}}
              />
            </Wrapper>
          </MantineProvider>
        </I18nextProvider>
      );

      const view = render(makeUi(null));
      const dialog = await screen.findByRole('dialog');
      await within(dialog).findByLabelText('KTV A1');

      const nameInput = within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/);
      fireEvent.change(nameInput, { target: { value: '   ' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
      expectSafe(
        (dialog.textContent ?? '').includes('Vui lòng nhập tên nhóm KTV.'),
        'M6 team nameRequiredError must be visible before conflict',
      );

      view.rerender(makeUi({ status: 'ready', record: teamV2, reload: () => {} }));
      expectSafe(
        (dialog.textContent ?? '').includes('Vui lòng nhập tên nhóm KTV.'),
        'M6 team nameRequiredError must still be visible right before clicking Load latest',
      );

      fireEvent.click(within(dialog).getByRole('button', { name: 'Tải bản mới' }));
      await waitForSafe(
        () => !(dialog.textContent ?? '').includes('Vui lòng nhập tên nhóm KTV.'),
        'M6 team nameRequiredError must clear after clicking Load latest',
      );
      expectSafe(nameInput.value === 'Nhóm Bản Mới', 'M6 team name replaced after Load latest');
    });

    it('T10-11 (M7 beforeTeam): refreshSession decision uses base after Load latest in both directions', async () => {
      const meId = 3;
      const candidatesWithMe: TeamCandidateDto[] = [
        {
          id: meId,
          username: 'me.eng',
          full_name: 'Chính Tôi KTV',
          roles: ['ENG'],
          team_id: null,
        },
        ...CANDIDATES_A,
      ];

      // Case A: me NOT in open snapshot (v1), IS in server v2 -> Load latest, remove me, save -> refreshSession = 1.
      {
        const v1 = makeTeam({
          id: 601,
          name: 'Nhóm M7A',
          lead_user_id: 101,
          members: [{ id: 103, full_name: 'KTV A1' }],
          version: 1,
        });
        const v2 = makeTeam({
          ...v1,
          members: [
            { id: 103, full_name: 'KTV A1' },
            { id: meId, full_name: 'Chính Tôi KTV' },
          ],
          version: 2,
        });
        const v3 = makeTeam({
          ...v1,
          members: [{ id: 103, full_name: 'KTV A1' }],
          version: 3,
        });
        let listCalls = 0;
        let putCalls = 0;
        let refreshCalls = 0;

        vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
          if (method === 'GET' && reqPath === '/me/preferences')
            return Promise.resolve(DEFAULT_PREF);
          if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
          if (method === 'GET' && reqPath === '/teams') {
            listCalls += 1;
            return Promise.resolve([listCalls === 1 ? v1 : listCalls === 2 ? v2 : v3]);
          }
          if (method === 'GET' && reqPath === '/teams/candidates')
            return Promise.resolve(candidatesWithMe);
          if (method === 'PUT' && reqPath === '/teams/601') {
            putCalls += 1;
            if (putCalls === 1) {
              return Promise.reject(
                new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
              );
            }
            return Promise.resolve(v3);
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

        await screen.findByTestId('team-row-601');
        fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm M7A' }));
        const dialog = await screen.findByRole('dialog');
        await within(dialog).findByLabelText('Chính Tôi KTV');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

        const loadBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
          name: 'Tải bản mới',
        });
        await waitForSafe(() => !loadBtn.disabled, 'M7A Load latest ready');
        fireEvent.click(loadBtn);
        await waitForSafe(
          () => within(dialog).getByLabelText<HTMLInputElement>('Chính Tôi KTV').checked,
          'M7A loaded v2 must include me',
        );
        fireEvent.click(within(dialog).getByLabelText('Chính Tôi KTV'));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

        await waitForSafe(() => screen.queryByRole('dialog') === null, 'M7A modal closes on save');
        expectSafe(
          refreshCalls === 1,
          'M7A removing me after loading v2 must trigger refreshSession exactly once',
        );
        cleanup();
        vi.restoreAllMocks();
        clearScopedWriteState();
      }

      // Case B: me IS in open snapshot (v1), NOT in server v2 -> Load latest, rename only, save -> refreshSession = 0.
      {
        const v1 = makeTeam({
          id: 602,
          name: 'Nhóm M7B',
          lead_user_id: 101,
          members: [{ id: meId, full_name: 'Chính Tôi KTV' }],
          version: 1,
        });
        const v2 = makeTeam({
          ...v1,
          members: [{ id: 103, full_name: 'KTV A1' }],
          version: 2,
        });
        const v3 = makeTeam({
          ...v2,
          name: 'Nhóm M7B Đổi Tên',
          version: 3,
        });
        let listCalls = 0;
        let putCalls = 0;
        let refreshCalls = 0;

        vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
          if (method === 'GET' && reqPath === '/me/preferences')
            return Promise.resolve(DEFAULT_PREF);
          if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
          if (method === 'GET' && reqPath === '/teams') {
            listCalls += 1;
            return Promise.resolve([listCalls === 1 ? v1 : listCalls === 2 ? v2 : v3]);
          }
          if (method === 'GET' && reqPath === '/teams/candidates')
            return Promise.resolve(candidatesWithMe);
          if (method === 'PUT' && reqPath === '/teams/602') {
            putCalls += 1;
            if (putCalls === 1) {
              return Promise.reject(
                new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
              );
            }
            return Promise.resolve(v3);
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

        await screen.findByTestId('team-row-602');
        fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm M7B' }));
        const dialog = await screen.findByRole('dialog');
        await within(dialog).findByLabelText('Chính Tôi KTV');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

        const loadBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
          name: 'Tải bản mới',
        });
        await waitForSafe(() => !loadBtn.disabled, 'M7B Load latest ready');
        fireEvent.click(loadBtn);
        await waitForSafe(
          () => !within(dialog).getByLabelText<HTMLInputElement>('Chính Tôi KTV').checked,
          'M7B loaded v2 must not include me',
        );
        fireEvent.change(within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/), {
          target: { value: 'Nhóm M7B Đổi Tên' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

        await waitForSafe(() => screen.queryByRole('dialog') === null, 'M7B modal closes on save');
        expectSafe(
          refreshCalls === 0,
          'M7B renaming when neither v2 nor v3 includes me must trigger 0 refreshSession',
        );
      }
    });

    it('T10-12 (M7, M8, M13): real fetch transport error; background GET settles v2 before continue-members PUT still sends v1; direct submit blocked when ready; non-candidate member visible & uncheckable', async () => {
      const createdV1 = makeTeam({
        id: 710,
        station_id: STATION_A.id,
        name: 'Nhóm Tạo T10-12',
        lead_user_id: 101,
        lead_full_name: CANDIDATES_A[0]!.full_name,
        active: true,
        members: [],
        version: 1,
      });
      const updatedV2External = makeTeam({
        id: 710,
        station_id: STATION_A.id,
        name: 'Nhóm Tạo T10-12 V2',
        lead_user_id: 991,
        lead_full_name: 'Trưởng Ngoài DS',
        active: true,
        members: [
          { id: 992, full_name: 'KTV Ngoài DS 1' },
          { id: 993, full_name: 'KTV Ngoài DS 2' },
        ],
        version: 2,
      });

      const requests: Array<{ method: string; path: string }> = [];
      const putBodies: Array<Record<string, unknown>> = [];
      let serverTeam: TeamDto | null = null;
      let teamsGetsAfterCreate = 0;

      const jsonRes = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });

      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const rawUrl =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const url = new URL(rawUrl, 'http://localhost');
        const reqPath = url.pathname.replace(/^\/api\/v1/, '');
        const method = (init?.method ?? 'GET').toUpperCase();
        requests.push({ method, path: reqPath });

        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(jsonRes(DEFAULT_PREF));
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve(jsonRes([STATION_A]));
        }
        if (method === 'GET' && reqPath === '/teams') {
          if (serverTeam !== null) {
            teamsGetsAfterCreate += 1;
          }
          return Promise.resolve(jsonRes(serverTeam ? [serverTeam] : []));
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          return Promise.resolve(jsonRes(CANDIDATES_A));
        }
        if (method === 'POST' && reqPath === '/teams') {
          // Immediately after POST, server advances to v2 so the post-create background GET settles v2 BEFORE continue-members!
          serverTeam = updatedV2External;
          return Promise.resolve(jsonRes(createdV1, 201));
        }
        if (method === 'PUT' && reqPath === '/teams/710') {
          const rawBody = typeof init?.body === 'string' ? init.body : '{}';
          const body = JSON.parse(rawBody) as Record<string, unknown>;
          putBodies.push(body);
          if (putBodies.length === 1) {
            // Real fetch transport rejection (not ApiRequestError 500).
            return Promise.reject(new TypeError('Failed to fetch'));
          }
          if (putBodies.length === 2) {
            return Promise.resolve(
              jsonRes(
                { code: 'STALE_VERSION', message: 'stale', details: { current_version: 2 } },
                409,
              ),
            );
          }
          const savedV3: TeamDto = {
            ...updatedV2External,
            members: [
              { id: 103, full_name: 'KTV A1' },
              { id: 992, full_name: 'KTV Ngoài DS 1' },
            ],
            version: 3,
          };
          serverTeam = savedV3;
          return Promise.resolve(jsonRes(savedV3));
        }
        return Promise.reject(new Error(`Unexpected fetch: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      const createBtn = await screen.findByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' });
      await waitForSafe(() => !createBtn.disabled, 'T10-12 create button enabled');
      fireEvent.click(createBtn);
      const dialog = await screen.findByRole('dialog');
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
        'Trạm Con A',
      );
      await within(dialog).findByLabelText('KTV A1');
      fireEvent.change(within(dialog).getByLabelText(/Tên nhóm/), {
        target: { value: 'Nhóm Tạo T10-12' },
      });
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
        CANDIDATES_A[0]!.full_name,
      );
      fireEvent.click(within(dialog).getByLabelText('KTV A1'));
      const saveBtn = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
      fireEvent.click(saveBtn);

      // Wait for step-2 PUT rejection AND background GET settling version 2 BEFORE clicking Save again!
      await waitForSafe(
        () =>
          putBodies.length === 1 &&
          teamsGetsAfterCreate >= 1 &&
          !saveBtn.disabled &&
          qc.getQueryData<TeamDto[]>(teamsKeys.listTeams(3))?.[0]?.version === 2,
        'T10-12 cache must settle with version 2 before continue-members save',
      );
      expectSafe(
        requests.filter((r) => r.method === 'POST').length === 1,
        'T10-12 POST must run once',
      );
      expect(putBodies[0]).toStrictEqual({
        name: 'Nhóm Tạo T10-12',
        lead_user_id: 101,
        active: true,
        member_ids: [103],
        base_version: 1,
      });

      // Click Save -> continue-members MUST still send base_version: 1 (from partialCreatedTeam, NOT cache v2!).
      fireEvent.click(saveBtn);
      await waitForSafe(() => putBodies.length === 2, 'T10-12 continue-members PUT must fire');
      expect(putBodies[1]).toStrictEqual({
        name: 'Nhóm Tạo T10-12',
        lead_user_id: 101,
        active: true,
        member_ids: [103],
        base_version: 1,
      });

      // ConflictAlert shown alone (M2), Load latest becomes ready.
      const loadLatestBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      await waitForSafe(() => !loadLatestBtn.disabled, 'T10-12 Load latest must enable');
      expectSafe(
        dialogAlerts(dialog).length === 1,
        'T10-12 continue-members conflict must render exactly 1 alert',
      );
      expectSafe(
        !(dialog.textContent ?? '').includes('nhưng chưa thêm được thành viên'),
        'T10-12 continue-members conflict must hide createdWithoutMembers',
      );

      // M7: Direct continue-members onSubmit while latest IS READY -> 0 PUT!
      const capturedSubmit = modalSpyState.latestProps!.onSubmit;
      const openSeq = modalSpyState.latestProps!.target!.openSeq;
      await act(async () => {
        await capturedSubmit({
          kind: 'continue-members',
          openSeq,
          stationSelectionSeq: 1,
          createdTeam: createdV1,
          input: {
            name: 'Bị Chặn Continue',
            lead_user_id: 101,
            active: true,
            member_ids: [103],
            base_version: 1,
          },
        });
      });
      expectSafe(
        putBodies.length === 2,
        'M7 direct continue-members submit when latest is ready must send 0 PUT',
      );

      // Click Load latest -> M2: createdWithoutMembers gone (0 alerts); M13: non-candidate members visible & checked!
      fireEvent.click(loadLatestBtn);
      await waitForSafe(
        () =>
          within(dialog).queryByRole('button', { name: 'Tải bản mới' }) === null &&
          !saveBtn.disabled,
        'T10-12 Load latest clears conflict and enables Save',
      );
      expectSafe(
        dialogAlerts(dialog).length === 0,
        'M2 after Load latest in continue-members there must be 0 alerts',
      );
      expectSafe(
        !(dialog.textContent ?? '').includes('nhưng chưa thêm được thành viên'),
        'M2 createdWithoutMembers must disappear after Load latest',
      );

      // M13: Both non-candidate members from v2 are shown checked, and user can uncheck one (993)!
      const extMember1 = within(dialog).getByLabelText<HTMLInputElement>('KTV Ngoài DS 1');
      const extMember2 = within(dialog).getByLabelText<HTMLInputElement>('KTV Ngoài DS 2');
      expectSafe(
        extMember1.checked && extMember2.checked,
        'M13 retained members must appear checked',
      );
      fireEvent.click(extMember2); // uncheck 993
      expectSafe(!extMember2.checked, 'M13 retained member must be uncheckable');

      // Add candidate KTV A1 (103), keep external lead 991 & remaining external member 992, save -> base_version 2.
      fireEvent.click(within(dialog).getByLabelText('KTV A1'));
      fireEvent.click(saveBtn);

      await waitForSafe(() => putBodies.length === 3, 'T10-12 final PUT must send');
      expectSafe(
        requests.filter((r) => r.method === 'POST').length === 1,
        'T10-12 must never send a second POST',
      );
      expect(putBodies[2]).toStrictEqual({
        name: 'Nhóm Tạo T10-12 V2',
        lead_user_id: 991,
        active: true,
        member_ids: [103, 992],
        base_version: 2,
      });
    });

    it('M2: single alert on partial network error, partial retry 500 before Load latest, session recovery + non-CONFLICT, and post-Load-latest 500 (clears createdWithoutMembers)', async () => {
      const meId = 3;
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
      const createdV1 = makeTeam({
        id: 720,
        station_id: STATION_A.id,
        name: 'Nhóm M2 Phiên',
        lead_user_id: meId,
        lead_full_name: 'Chính Tôi Lead',
        members: [],
        version: 1,
      });
      const latestV2 = makeTeam({
        ...createdV1,
        name: 'Nhóm M2 Bản 2',
        members: [{ id: 104, full_name: 'KTV A2' }],
        version: 2,
      });

      // Part A: session_refresh_failed + STALE_VERSION -> 1 alert -> session retry -> ConflictAlert -> Load latest -> next Save 500 -> ONLY 500 error (NO createdWithoutMembers)!
      {
        const requests: Array<{ method: string; path: string }> = [];
        let meCalls = 0;
        let created = false;
        let putCalls = 0;

        vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
          requests.push({ method, path: reqPath });
          if (method === 'GET' && reqPath === '/me/preferences')
            return Promise.resolve(DEFAULT_PREF);
          if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
          if (method === 'GET' && reqPath === '/teams') {
            return Promise.resolve(created ? [latestV2] : []);
          }
          if (method === 'GET' && reqPath === '/teams/candidates') {
            return Promise.resolve(candidatesWithMe);
          }
          if (method === 'POST' && reqPath === '/teams') {
            created = true;
            return Promise.resolve(createdV1);
          }
          if (method === 'PUT' && reqPath === '/teams/720') {
            putCalls += 1;
            if (putCalls === 1) {
              return Promise.reject(
                new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
              );
            }
            return Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'server error'));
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

        const createBtn = await screen.findByRole<HTMLButtonElement>('button', {
          name: 'Tạo nhóm',
        });
        await waitForSafe(() => !createBtn.disabled, 'M2-A create button enabled');
        fireEvent.click(createBtn);
        const dialog = await screen.findByRole('dialog');
        selectMantineOption(
          within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
          'Trạm Con A',
        );
        await within(dialog).findByLabelText('KTV A1');
        fireEvent.change(within(dialog).getByLabelText(/Tên nhóm/), {
          target: { value: 'Nhóm M2 Phiên' },
        });
        selectMantineOption(
          within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
          'Chính Tôi Lead',
        );
        fireEvent.click(within(dialog).getByLabelText('KTV A1'));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

        // During session_refresh_failed: ONLY 1 alert (savedSessionFailed + Retry Session).
        const retrySessionBtn = await within(dialog).findByRole('button', {
          name: 'Thử lại cập nhật phiên',
        });
        expectSafe(
          dialogAlerts(dialog).length === 1,
          'M2-A session_refresh_failed + STALE_VERSION must render exactly 1 alert',
        );
        expectSafe(
          within(dialog).queryByRole('button', { name: 'Tải lại' }) === null &&
            within(dialog).queryByRole('button', { name: 'Tải bản mới' }) === null,
          'M2-A must not show ConflictAlert reload/load buttons while session refresh failed',
        );
        expectSafe(
          !(dialog.textContent ?? '').includes('nhưng chưa thêm được thành viên'),
          'M2-A must not show createdWithoutMembers alongside session recovery on STALE_VERSION',
        );

        const postsBeforeRetry = requests.filter((r) => r.method === 'POST').length;
        const putsBeforeRetry = requests.filter((r) => r.method === 'PUT').length;
        fireEvent.click(retrySessionBtn);

        const loadLatestBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
          name: 'Tải bản mới',
        });
        await waitForSafe(
          () => !loadLatestBtn.disabled,
          'M2-A Load latest enables after session retry',
        );
        expectSafe(meCalls === 2, 'M2-A retrySessionRefresh must call /me once');
        expectSafe(
          requests.filter((r) => r.method === 'POST').length === postsBeforeRetry &&
            requests.filter((r) => r.method === 'PUT').length === putsBeforeRetry,
          'M2-A session retry must issue 0 POST and 0 PUT',
        );
        expectSafe(
          dialogAlerts(dialog).length === 1,
          'M2-A after session retry ConflictAlert must be the single alert',
        );

        // Load latest -> 0 alerts, needsMembers cleared!
        fireEvent.click(loadLatestBtn);
        await waitForSafe(
          () => within(dialog).queryByRole('button', { name: 'Tải bản mới' }) === null,
          'M2-A ConflictAlert disappears after Load latest',
        );
        expectSafe(dialogAlerts(dialog).length === 0, 'M2-A 0 alerts after Load latest');

        // Next Save after Load latest fails with 500 -> ONLY 1 alert (500 submit error), NO createdWithoutMembers!
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(
          () => (dialog.textContent ?? '').includes('Máy chủ gặp sự cố. Vui lòng thử lại sau.'),
          'M2-A post-Load-latest 500 must show server error',
        );
        expectSafe(
          dialogAlerts(dialog).length === 1,
          'M2-A post-Load-latest 500 must render exactly 1 alert',
        );
        expectSafe(
          !(dialog.textContent ?? '').includes('nhưng chưa thêm được thành viên'),
          'M2-A post-Load-latest 500 must NOT re-show createdWithoutMembers',
        );

        cleanup();
        vi.restoreAllMocks();
        clearScopedWriteState();
      }

      // Part B: Partial create network error -> 1 combined alert; retry Save 500 (still before Load latest) -> 1 combined alert;
      // also partial create network error + session_refresh_failed -> ONLY session recovery alert (1 alert)!
      {
        let created = false;
        let putCalls = 0;
        let meCalls = 0;
        vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
          if (method === 'GET' && reqPath === '/me/preferences')
            return Promise.resolve(DEFAULT_PREF);
          if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
          if (method === 'GET' && reqPath === '/teams') {
            return Promise.resolve(created ? [createdV1] : []);
          }
          if (method === 'GET' && reqPath === '/teams/candidates') {
            return Promise.resolve(candidatesWithMe);
          }
          if (method === 'POST' && reqPath === '/teams') {
            created = true;
            return Promise.resolve(createdV1);
          }
          if (method === 'PUT' && reqPath === '/teams/720') {
            putCalls += 1;
            if (putCalls === 1) {
              return Promise.reject(new TypeError('Failed to fetch'));
            }
            return Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'server error'));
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

        const createBtn = await screen.findByRole<HTMLButtonElement>('button', {
          name: 'Tạo nhóm',
        });
        await waitForSafe(() => !createBtn.disabled, 'M2-B create button enabled');
        fireEvent.click(createBtn);
        const dialog = await screen.findByRole('dialog');
        selectMantineOption(
          within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
          'Trạm Con A',
        );
        await within(dialog).findByLabelText('KTV A1');
        fireEvent.change(within(dialog).getByLabelText(/Tên nhóm/), {
          target: { value: 'Nhóm M2 Phiên' },
        });
        selectMantineOption(
          within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
          'Chính Tôi Lead',
        );
        fireEvent.click(within(dialog).getByLabelText('KTV A1'));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

        // 1. With session_refresh_failed + non-CONFLICT network error -> ONLY 1 alert (session recovery)!
        const retrySessionBtn = await within(dialog).findByRole('button', {
          name: 'Thử lại cập nhật phiên',
        });
        expectSafe(
          dialogAlerts(dialog).length === 1,
          'M2-B session_refresh_failed + network error must render exactly 1 alert',
        );
        expectSafe(
          !(dialog.textContent ?? '').includes('nhưng chưa thêm được thành viên') &&
            !(dialog.textContent ?? '').includes('Không thể kết nối tới máy chủ'),
          'M2-B session_refresh_failed must hide createdWithoutMembers and network error until recovered',
        );

        // 2. Recover session -> now partial create network error shows EXACTLY 1 alert containing BOTH createdWithoutMembers AND network error!
        fireEvent.click(retrySessionBtn);
        const saveBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
          name: 'Lưu',
        });
        await waitForSafe(
          () => !saveBtn.disabled,
          'M2-B Save unlocks after session retry & reload',
        );
        const alertsAfterNet = dialogAlerts(dialog);
        expectSafe(
          alertsAfterNet.length === 1,
          'M2-B partial create network error must render exactly 1 alert',
        );
        expectSafe(
          (alertsAfterNet[0]?.textContent ?? '').includes('nhưng chưa thêm được thành viên') &&
            (alertsAfterNet[0]?.textContent ?? '').includes(
              'Không thể kết nối tới máy chủ. Vui lòng kiểm tra mạng và thử lại.',
            ),
          'M2-B single alert must contain both createdWithoutMembers and mapped network error',
        );

        // 3. Retry Save (still before Load latest) -> 500 error -> STILL 1 alert containing BOTH createdWithoutMembers AND 500 error!
        fireEvent.click(saveBtn);
        await waitForSafe(
          () => (dialog.textContent ?? '').includes('Máy chủ gặp sự cố. Vui lòng thử lại sau.'),
          'M2-B retry Save 500 shows server error',
        );
        const alertsAfter500 = dialogAlerts(dialog);
        expectSafe(
          alertsAfter500.length === 1,
          'M2-B retry Save 500 before Load latest must render exactly 1 alert',
        );
        expectSafe(
          (alertsAfter500[0]?.textContent ?? '').includes('nhưng chưa thêm được thành viên') &&
            (alertsAfter500[0]?.textContent ?? '').includes(
              'Máy chủ gặp sự cố. Vui lòng thử lại sau.',
            ),
          'M2-B retry Save 500 single alert must contain both createdWithoutMembers and 500 error',
        );
      }
    });

    it('M2 (unsettled list during partial create): GET pending, GET 500, and GET recovered each render exactly 1 alert with expected text, Reload button, and Save lock', async () => {
      const createdV1 = makeTeam({
        id: 721,
        station_id: STATION_A.id,
        name: 'Nhóm M2 Danh Sách',
        lead_user_id: 101,
        lead_full_name: CANDIDATES_A[0]!.full_name,
        members: [],
        version: 1,
      });
      const reloadPendingDeferred = createDeferred<TeamDto[]>();
      const requests: Array<{ method: string; path: string }> = [];
      let teamsGetCalls = 0;

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        requests.push({ method, path: reqPath });
        if (method === 'GET' && reqPath === '/me/preferences') return Promise.resolve(DEFAULT_PREF);
        if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
        if (method === 'GET' && reqPath === '/teams') {
          teamsGetCalls += 1;
          if (teamsGetCalls === 1) return Promise.resolve([]);
          if (teamsGetCalls === 2) return reloadPendingDeferred.promise;
          return Promise.resolve([createdV1]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          return Promise.resolve(CANDIDATES_A);
        }
        if (method === 'POST' && reqPath === '/teams') {
          return Promise.resolve(createdV1);
        }
        if (method === 'PUT' && reqPath === '/teams/721') {
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      const createBtn = await screen.findByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' });
      await waitForSafe(() => !createBtn.disabled, 'M2-C create button enabled');
      fireEvent.click(createBtn);
      const dialog = await screen.findByRole('dialog');
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
        'Trạm Con A',
      );
      await within(dialog).findByLabelText('KTV A1');
      fireEvent.change(within(dialog).getByLabelText(/Tên nhóm/), {
        target: { value: 'Nhóm M2 Danh Sách' },
      });
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
        CANDIDATES_A[0]!.full_name,
      );
      fireEvent.click(within(dialog).getByLabelText('KTV A1'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      // Milestone 1: GET /teams (#2) is PENDING -> exact 1 alert, no Reload button, Save disabled.
      await waitForSafe(
        () =>
          teamsGetCalls === 2 &&
          modalSpyState.latestProps?.isSubmitting === false &&
          (dialog.textContent ?? '').includes('nhưng chưa thêm được thành viên'),
        'M2-C M1 partial notice rendered while GET pending',
      );
      const saveBtn = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
      const alertsPending = dialogAlerts(dialog);
      expectSafe(
        alertsPending.length === 1,
        'M2-C M1 GET pending during partial create must render exactly 1 alert',
      );
      expectSafe(
        (alertsPending[0]?.textContent ?? '').includes('nhưng chưa thêm được thành viên') &&
          (alertsPending[0]?.textContent ?? '').includes(
            'Không thể kết nối tới máy chủ. Vui lòng kiểm tra mạng và thử lại.',
          ) &&
          (alertsPending[0]?.textContent ?? '').includes(
            'Đang đồng bộ danh sách thành viên hiện tại',
          ),
        'M2-C M1 single alert must include partial notice, network error, and unsettled text',
      );
      expectSafe(
        within(dialog).queryByRole('button', { name: 'Tải lại' }) === null,
        'M2-C M1 GET pending must not show Reload button while fetching',
      );
      expectSafe(saveBtn.disabled, 'M2-C M1 Save must stay disabled while GET pending');

      // Milestone 2: GET /teams (#2) returns 500 -> STILL exact 1 alert, Reload button INSIDE that alert, Save disabled.
      act(() => {
        reloadPendingDeferred.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'list failed'));
      });
      const reloadBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
        name: 'Tải lại',
      });
      const alerts500 = dialogAlerts(dialog);
      expectSafe(
        alerts500.length === 1,
        'M2-C M2 GET 500 during partial create must render exactly 1 alert',
      );
      expectSafe(
        within(alerts500[0]!).queryByRole('button', { name: 'Tải lại' }) !== null,
        'M2-C M2 Reload button must be inside the single partial-create alert',
      );
      expectSafe(
        (alerts500[0]?.textContent ?? '').includes('nhưng chưa thêm được thành viên') &&
          (alerts500[0]?.textContent ?? '').includes(
            'Không thể kết nối tới máy chủ. Vui lòng kiểm tra mạng và thử lại.',
          ) &&
          (alerts500[0]?.textContent ?? '').includes('Đang đồng bộ danh sách thành viên hiện tại'),
        'M2-C M2 single alert must keep partial notice, network error, and unsettled text',
      );
      expectSafe(saveBtn.disabled, 'M2-C M2 Save must stay disabled when GET 500');

      // Milestone 3: Click Reload -> exact 1 GET /teams (#3) succeeds -> 1 alert without Reload/unsettled text, Save unlocked.
      const reqsBeforeReload = requests.length;
      fireEvent.click(reloadBtn);
      await waitForSafe(() => !saveBtn.disabled, 'M2-C M3 Save unlocks after Reload succeeds');
      expect(requests.slice(reqsBeforeReload)).toStrictEqual([{ method: 'GET', path: '/teams' }]);
      const alertsRecovered = dialogAlerts(dialog);
      expectSafe(
        alertsRecovered.length === 1,
        'M2-C M3 recovered list must still render exactly 1 alert',
      );
      expectSafe(
        within(dialog).queryByRole('button', { name: 'Tải lại' }) === null,
        'M2-C M3 recovered list must remove Reload button',
      );
      expectSafe(
        (alertsRecovered[0]?.textContent ?? '').includes('nhưng chưa thêm được thành viên') &&
          (alertsRecovered[0]?.textContent ?? '').includes(
            'Không thể kết nối tới máy chủ. Vui lòng kiểm tra mạng và thử lại.',
          ) &&
          !(alertsRecovered[0]?.textContent ?? '').includes(
            'Đang đồng bộ danh sách thành viên hiện tại',
          ),
        'M2-C M3 recovered alert must keep partial+network text and clear unsettled text',
      );
    });

    it.each([
      {
        label: 'missing members',
        corrupt: (t: TeamDto) => ({ ...t, members: undefined }) as unknown as TeamDto,
      },
      {
        label: 'members: [null]',
        corrupt: (t: TeamDto) => ({ ...t, members: [null] }) as unknown as TeamDto,
      },
      {
        label: 'member missing id',
        corrupt: (t: TeamDto) => ({ ...t, members: [{}] }) as unknown as TeamDto,
      },
      {
        label: 'member non-integer id',
        corrupt: (t: TeamDto) => ({ ...t, members: [{ id: 1.5, full_name: 'KTV Lỗi' }] }),
      },
      {
        label: 'member id 0',
        corrupt: (t: TeamDto) => ({ ...t, members: [{ id: 0, full_name: 'KTV ID 0' }] }),
      },
      {
        label: 'second member id 0',
        corrupt: (t: TeamDto) => ({
          ...t,
          members: [
            { id: 1, full_name: 'KTV ID 1' },
            { id: 0, full_name: 'KTV ID 0' },
          ],
        }),
      },
      {
        label: 'missing version',
        corrupt: (t: TeamDto) => ({ ...t, version: undefined }) as unknown as TeamDto,
      },
      { label: 'version 0', corrupt: (t: TeamDto) => ({ ...t, version: 0 }) },
      { label: 'version 1.5', corrupt: (t: TeamDto) => ({ ...t, version: 1.5 }) },
    ])(
      'M3/B3 (Teams): unusable TeamDto ($label) does not crash list, is failed on conflict reload, opens EditTeamModalHost locked with Reload (1 GET) -> good record unlocks & saves, 0 extra PUT',
      async ({ corrupt }) => {
        const goodV1 = makeTeam({
          id: 501,
          name: 'Nhóm Hợp Lệ',
          lead_user_id: 101,
          lead_full_name: CANDIDATES_A[0]!.full_name,
          members: [{ id: 103, full_name: 'KTV A1' }],
          version: 1,
        });
        const badV2 = corrupt(
          makeTeam({
            id: 501,
            name: 'Nhóm Lỗi Cấu Trúc',
            lead_user_id: 102,
            lead_full_name: CANDIDATES_A[1]!.full_name,
            members: [{ id: 104, full_name: 'KTV A2' }],
            version: 2,
          }),
        );
        const goodV2 = makeTeam({
          id: 501,
          name: 'Nhóm Bản 2 Đủ',
          lead_user_id: 102,
          lead_full_name: CANDIDATES_A[1]!.full_name,
          members: [{ id: 104, full_name: 'KTV A2' }],
          version: 2,
        });

        let listMode: 'good1' | 'bad2' | 'good2' = 'good1';
        let putMode: 'stale' | 'ok' = 'stale';
        const requests: Array<{ method: string; path: string }> = [];

        vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
          requests.push({ method, path: reqPath });
          if (method === 'GET' && reqPath === '/me/preferences')
            return Promise.resolve(DEFAULT_PREF);
          if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
          if (method === 'GET' && reqPath === '/teams') {
            if (listMode === 'good1') return Promise.resolve([goodV1]);
            if (listMode === 'bad2') return Promise.resolve([badV2]);
            return Promise.resolve([goodV2]);
          }
          if (method === 'GET' && reqPath === '/teams/candidates')
            return Promise.resolve(CANDIDATES_A);
          if (method === 'PUT' && reqPath === '/teams/501') {
            if (putMode === 'stale') {
              return Promise.reject(
                new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
              );
            }
            const body = opts?.body as Record<string, unknown>;
            return Promise.resolve({ ...goodV2, name: String(body['name']), version: 3 });
          }
          return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
        });

        const session = createFakeSession({
          me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
        });
        const qc = createTestQueryClient();
        const pageView = renderTeamsPage(session, qc);

        await screen.findByTestId('team-row-501');
        fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm Hợp Lệ' }));
        const dialog = await screen.findByRole('dialog');
        await within(dialog).findByLabelText('KTV A1');

        const nameInput = within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/);
        fireEvent.change(nameInput, { target: { value: 'Nháp Phải Giữ Nguyên' } });

        listMode = 'bad2';
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

        // Malformed latest -> status='failed' (Reload button shown, NOT Load latest), draft preserved, Save disabled!
        const reloadBtn = await within(dialog).findByRole('button', { name: 'Tải lại' });
        expectSafe(
          within(dialog).queryByRole('button', { name: 'Tải bản mới' }) === null,
          'M3 malformed team must not enable Load latest',
        );
        expectSafe(
          within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
          'M3 malformed team must keep Save disabled',
        );
        expectSafe(
          nameInput.value === 'Nháp Phải Giữ Nguyên',
          'M3 malformed team must preserve user draft',
        );

        // Reload with good v2 -> exact 1 GET /teams, Load latest appears, 0 extra PUT!
        const reqBeforeConflictReload = requests.length;
        listMode = 'good2';
        fireEvent.click(reloadBtn);
        const loadLatestBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
          name: 'Tải bản mới',
        });
        await waitForSafe(() => !loadLatestBtn.disabled, 'M3 Reload must recover with usable v2');
        expect(requests.slice(reqBeforeConflictReload)).toStrictEqual([
          { method: 'GET', path: '/teams' },
        ]);

        // Close, switch list to badV2 -> list renders without crashing; clicking Edit opens EditTeamModalHost locked with Reload!
        fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
        await waitForSafe(() => screen.queryByRole('dialog') === null, 'M3 modal closes');

        listMode = 'bad2';
        act(() => {
          void qc.invalidateQueries({ queryKey: teamsKeys.listTeams(3), exact: true });
        });
        await waitForSafe(
          () => screen.queryByRole('button', { name: 'Sửa nhóm Nhóm Lỗi Cấu Trúc' }) !== null,
          'M3 list must render corrupt team row without crashing',
        );

        const reqBeforeBadOpen = requests.length;
        fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm Lỗi Cấu Trúc' }));
        const blockedDialog = await screen.findByRole('dialog');
        expectSafe(
          within(blockedDialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
          'M3 opening malformed team must keep Save disabled',
        );
        expectSafe(
          (blockedDialog.textContent ?? '').includes('Đang đồng bộ danh sách thành viên hiện tại'),
          'M3 opening malformed team must show warning',
        );
        expect(requests.slice(reqBeforeBadOpen)).toStrictEqual([]);

        // Click Reload inside EditTeamModalHost -> exact 1 GET /teams -> goodV2 arrives -> form opens with full data & saves!
        const reqBeforeHostReload = requests.length;
        listMode = 'good2';
        putMode = 'ok';
        fireEvent.click(within(blockedDialog).getByRole('button', { name: 'Tải lại' }));
        await waitForSafe(() => {
          const currentDialog = screen.queryByRole('dialog');
          return (
            currentDialog !== null && within(currentDialog).queryByLabelText('KTV A2') !== null
          );
        }, 'M3 EditTeamModalHost transitions to TeamFormBody with KTV A2');
        const readyDialog = screen.getByRole('dialog');
        expectTeamDraft(
          readyDialog,
          {
            name: 'Nhóm Bản 2 Đủ',
            lead: CANDIDATES_A[1]!.full_name,
            candidateIds: CANDIDATES_A_IDS,
            checkedMemberIds: [104],
            active: true,
          },
          'M3 EditTeamModalHost after good reload',
        );
        expect(
          requests.slice(reqBeforeHostReload).filter((r) => r.path === '/teams'),
        ).toStrictEqual([{ method: 'GET', path: '/teams' }]);
        expectSafe(
          requests.slice(reqBeforeHostReload).filter((r) => r.method === 'PUT').length === 0,
          'M3 reload must send 0 PUT',
        );

        fireEvent.change(within(readyDialog).getByLabelText<HTMLInputElement>(/Tên nhóm/), {
          target: { value: 'Nhóm M3 Đã Lưu' },
        });
        fireEvent.click(within(readyDialog).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(
          () => screen.queryByRole('dialog') === null,
          'M3 recovered form must save cleanly',
        );
        expectSafe(
          requests.filter((r) => r.method === 'PUT').length === 2,
          'M3 total PUT count must be 2 (initial stale + recovered save)',
        );

        // Direct EditTeamModalHost check: passing unusable settledTeam directly must NEVER latch it!
        pageView.unmount();
        const Wrapper = session.createWrapper(qc);
        const directView = render(
          <I18nextProvider i18n={i18n}>
            <MantineProvider env="test" theme={vpmTheme}>
              <Wrapper>
                <TeamFormModal
                  opened
                  target={{
                    kind: 'edit',
                    teamId: badV2.id,
                    openSeq: 99,
                    listQueryKey: teamsKeys.listTeams(3),
                  }}
                  stations={[STATION_A]}
                  canManageTeams
                  sessionReady
                  userId={3}
                  isSubmitting={false}
                  syncPhase="idle"
                  submitError={null}
                  conflict={null}
                  partialCreatedTeam={null}
                  settledTeam={badV2}
                  onLatestLoaded={() => {}}
                  onClose={() => {}}
                  onSubmit={() => {}}
                />
              </Wrapper>
            </MantineProvider>
          </I18nextProvider>,
        );
        const directDialog = await screen.findByRole('dialog');
        expectSafe(
          within(directDialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled &&
            (directDialog.textContent ?? '').includes('Đang đồng bộ danh sách thành viên hiện tại'),
          'M3 direct EditTeamModalHost must refuse to latch unusable settledTeam',
        );
        directView.unmount();
      },
    );

    it.each([
      {
        label: 'members: [null]',
        corrupt: (t: TeamDto) => ({ ...t, members: [null] }) as unknown as TeamDto,
      },
      {
        label: 'version: 1.5',
        corrupt: (t: TeamDto) => ({ ...t, version: 1.5 }),
      },
    ])(
      'B3 (Teams POST corrupt): unusable POST response ($label) renders dialog safely, locks Save with 0 PUT, then Load latest from good GET lets user re-select members and send 1 PUT with good base_version',
      async ({ corrupt }) => {
        const createdCorrupt = corrupt(
          makeTeam({
            id: 785,
            station_id: STATION_A.id,
            name: 'Nhóm B3 POST Hỏng',
            lead_user_id: 101,
            lead_full_name: CANDIDATES_A[0]!.full_name,
            members: [],
            active: true,
            version: 1,
          }),
        );
        const goodFromGet = makeTeam({
          id: 785,
          station_id: STATION_A.id,
          name: 'Nhóm B3 Bản Tốt',
          lead_user_id: 102,
          lead_full_name: CANDIDATES_A[1]!.full_name,
          members: [],
          active: false,
          version: 4,
        });

        let teamsGetCalls = 0;
        const postGetDeferred = createDeferred<TeamDto[]>();
        const requests: Array<{ method: string; path: string }> = [];
        const putBodies: Array<Record<string, unknown>> = [];

        vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
          requests.push({ method, path: reqPath });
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
              return postGetDeferred.promise;
            }
            return Promise.resolve([
              {
                ...goodFromGet,
                members: [
                  { id: 103, full_name: 'KTV A1' },
                  { id: 104, full_name: 'KTV A2' },
                ],
                version: 5,
              },
            ]);
          }
          if (method === 'GET' && reqPath === '/teams/candidates') {
            return Promise.resolve(CANDIDATES_A);
          }
          if (method === 'POST' && reqPath === '/teams') {
            return Promise.resolve(createdCorrupt);
          }
          if (method === 'PUT' && reqPath === '/teams/785') {
            const body = opts?.body as Record<string, unknown>;
            putBodies.push(body);
            return Promise.resolve({
              ...goodFromGet,
              members: [
                { id: 103, full_name: 'KTV A1' },
                { id: 104, full_name: 'KTV A2' },
              ],
              version: 5,
            });
          }
          return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
        });

        const session = createFakeSession({
          me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
        });
        const qc = createTestQueryClient();
        renderTeamsPage(session, qc);

        const createBtn = await screen.findByRole<HTMLButtonElement>('button', {
          name: 'Tạo nhóm',
        });
        await waitForSafe(() => !createBtn.disabled, 'B3 POST corrupt create enabled');
        fireEvent.click(createBtn);
        const dialog = await screen.findByRole('dialog');
        selectMantineOption(
          within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
          'Trạm Con A',
        );
        await within(dialog).findByLabelText('KTV A1');
        fireEvent.change(within(dialog).getByLabelText(/Tên nhóm/), {
          target: { value: 'Nhóm B3 POST Hỏng' },
        });
        selectMantineOption(
          within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
          CANDIDATES_A[0]!.full_name,
        );
        fireEvent.click(within(dialog).getByLabelText('KTV A1'));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

        const loadLatestBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
          name: 'Tải bản mới',
        });
        const saveBtn = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
        expectSafe(
          loadLatestBtn.disabled,
          'B3 POST corrupt Load latest disabled while GET pending',
        );
        expectSafe(saveBtn.disabled, 'B3 POST corrupt Save must stay disabled while GET pending');
        expectSafe(
          requests.filter((r) => r.method === 'POST').length === 1 &&
            requests.filter((r) => r.method === 'PUT').length === 0,
          'B3 POST corrupt must send 1 POST and 0 PUT',
        );

        act(() => {
          postGetDeferred.resolve([goodFromGet]);
        });
        await waitForSafe(
          () => !loadLatestBtn.disabled,
          'B3 POST corrupt Load latest enables when good GET settles',
        );
        expectSafe(saveBtn.disabled, 'B3 POST corrupt Save must stay disabled before Load latest');
        expectSafe(
          requests.filter((r) => r.method === 'PUT').length === 0,
          'B3 POST corrupt must send 0 PUT before Load latest',
        );

        fireEvent.click(loadLatestBtn);
        await waitForSafe(
          () =>
            within(dialog).queryByRole('button', { name: 'Tải bản mới' }) === null &&
            !saveBtn.disabled,
          'B3 POST corrupt Load latest clears conflict and unlocks Save',
        );
        expectTeamDraft(
          dialog,
          {
            name: 'Nhóm B3 Bản Tốt',
            lead: CANDIDATES_A[1]!.full_name,
            candidateIds: CANDIDATES_A_IDS,
            checkedMemberIds: [],
            active: false,
          },
          'B3 POST corrupt draft after Load latest',
        );
        expectSafe(
          requests.filter((r) => r.method === 'PUT').length === 0,
          'B3 POST corrupt must send 0 PUT on Load latest',
        );

        fireEvent.click(within(dialog).getByLabelText('KTV A1'));
        fireEvent.click(within(dialog).getByLabelText('KTV A2'));
        fireEvent.click(saveBtn);
        await waitForSafe(
          () => screen.queryByRole('dialog') === null,
          'B3 POST corrupt recovered Save closes dialog',
        );
        expect(putBodies).toStrictEqual([
          {
            name: 'Nhóm B3 Bản Tốt',
            lead_user_id: 102,
            active: false,
            member_ids: [103, 104],
            base_version: 4,
          },
        ]);
        expectSafe(
          requests.filter((r) => r.method === 'POST').length === 1 &&
            requests.filter((r) => r.method === 'PUT').length === 1,
          'B3 POST corrupt total writes must be 1 POST and 1 PUT',
        );
      },
    );

    it.each([
      {
        label: 'id: 0',
        corrupt: (t: TeamDto) => ({ ...t, id: 0 }),
      },
      {
        label: 'missing id',
        corrupt: (t: TeamDto) => ({ ...t, id: undefined }) as unknown as TeamDto,
      },
      {
        label: 'id: 1.5',
        corrupt: (t: TeamDto) => ({ ...t, id: 1.5 }),
      },
      {
        label: 'id wrong type string',
        corrupt: (t: TeamDto) => ({ ...t, id: '1' }) as unknown as TeamDto,
      },
    ])(
      'B3 (Teams POST invalid id): unusable POST response ($label) enters missing conflict state with only Close enabled, 0 PUT, and reloads teams list',
      async ({ corrupt }) => {
        const existingTeam = makeTeam({
          id: 501,
          station_id: STATION_A.id,
          name: 'Nhóm Có Sẵn',
          lead_user_id: 101,
          lead_full_name: CANDIDATES_A[0]!.full_name,
          members: [],
          version: 1,
        });
        const createdBadId = corrupt(
          makeTeam({
            id: 786,
            station_id: STATION_A.id,
            name: 'Nhóm ID Hỏng',
            lead_user_id: 101,
            lead_full_name: CANDIDATES_A[0]!.full_name,
            members: [],
            active: true,
            version: 1,
          }),
        );

        let teamsGetCalls = 0;
        const requests: Array<{ method: string; path: string }> = [];

        vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
          requests.push({ method, path: reqPath });
          if (method === 'GET' && reqPath === '/me/preferences') {
            return Promise.resolve(DEFAULT_PREF);
          }
          if (method === 'GET' && reqPath === '/stations') {
            return Promise.resolve([STATION_A]);
          }
          if (method === 'GET' && reqPath === '/teams') {
            teamsGetCalls += 1;
            return Promise.resolve([existingTeam]);
          }
          if (method === 'GET' && reqPath === '/teams/candidates') {
            return Promise.resolve(CANDIDATES_A);
          }
          if (method === 'POST' && reqPath === '/teams') {
            return Promise.resolve(createdBadId);
          }
          if (method === 'PUT' && reqPath.startsWith('/teams/')) {
            return Promise.resolve({ ...existingTeam, version: 2 });
          }
          return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
        });

        const session = createFakeSession({
          me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
        });
        const qc = createTestQueryClient();
        renderTeamsPage(session, qc);

        await screen.findByTestId('team-row-501');
        const createBtn = screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' });
        await waitForSafe(() => !createBtn.disabled, 'B3 POST invalid id create enabled');
        fireEvent.click(createBtn);
        const dialog = await screen.findByRole('dialog');
        selectMantineOption(
          within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
          'Trạm Con A',
        );
        await within(dialog).findByLabelText('KTV A1');
        fireEvent.change(within(dialog).getByLabelText(/Tên nhóm/), {
          target: { value: 'Nhóm ID Hỏng' },
        });
        selectMantineOption(
          within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
          CANDIDATES_A[0]!.full_name,
        );
        fireEvent.click(within(dialog).getByLabelText('KTV A1'));
        const getsBeforeSave = teamsGetCalls;
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

        await waitForSafe(
          () =>
            (dialog.textContent ?? '').includes('Bản ghi này không còn trong danh sách đang xem.'),
          'B3 POST invalid id must enter missing conflict state',
        );
        expectSafe(
          within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
          'B3 POST invalid id must keep Save disabled',
        );
        expectSafe(
          within(dialog).queryByRole('button', { name: 'Tải lại' }) === null &&
            within(dialog).queryByRole('button', { name: 'Tải bản mới' }) === null &&
            within(dialog).queryByRole('button', { name: 'Hủy' }) === null,
          'B3 POST invalid id must offer neither Reload nor Load latest nor Cancel',
        );
        expectSafe(
          requests.filter((r) => r.method === 'POST').length === 1 &&
            requests.filter((r) => r.method === 'PUT').length === 0,
          'B3 POST invalid id must send 1 POST and 0 PUT',
        );
        expectSafe(
          teamsGetCalls === getsBeforeSave + 1,
          'B3 POST invalid id must reload teams list exactly once',
        );

        const closeButtons = within(dialog).getAllByRole<HTMLButtonElement>('button', {
          name: 'Đóng',
        });
        expectSafe(
          closeButtons.length >= 2 && !closeButtons[closeButtons.length - 1]!.disabled,
          'B3 POST invalid id must show enabled Close footer button',
        );
        const reqBeforeClose = requests.length;
        fireEvent.click(closeButtons[closeButtons.length - 1]!);
        await waitForSafe(
          () => screen.queryByRole('dialog') === null,
          'B3 POST invalid id Close button closes dialog',
        );
        expect(requests.slice(reqBeforeClose)).toStrictEqual([]);
      },
    );

    it('M3/B3 (Teams continue-members): unusable TeamDto (missing members) on conflict reload keeps draft, shows Reload, and sends 0 PUT', async () => {
      const createdV1 = makeTeam({
        id: 511,
        name: 'Nhóm Continue M3',
        lead_user_id: 101,
        members: [],
        version: 1,
      });
      const badV2 = { ...createdV1, version: 2, members: undefined } as unknown as TeamDto;
      const goodV2 = makeTeam({
        ...createdV1,
        name: 'Nhóm Continue M3 V2',
        members: [{ id: 104, full_name: 'KTV A2' }],
        version: 2,
      });

      let listMode: 'empty' | 'bad2' | 'good2' = 'empty';
      const requests: Array<{ method: string; path: string }> = [];

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        requests.push({ method, path: reqPath });
        if (method === 'GET' && reqPath === '/me/preferences') return Promise.resolve(DEFAULT_PREF);
        if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
        if (method === 'GET' && reqPath === '/teams') {
          if (listMode === 'empty') return Promise.resolve([]);
          if (listMode === 'bad2') return Promise.resolve([badV2]);
          return Promise.resolve([goodV2]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates')
          return Promise.resolve(CANDIDATES_A);
        if (method === 'POST' && reqPath === '/teams') {
          listMode = 'bad2';
          return Promise.resolve(createdV1);
        }
        if (method === 'PUT' && reqPath === '/teams/511') {
          return Promise.reject(
            new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
          );
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      const createBtn = await screen.findByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' });
      await waitForSafe(() => !createBtn.disabled, 'M3 continue create enabled');
      fireEvent.click(createBtn);
      const dialog = await screen.findByRole('dialog');
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
        'Trạm Con A',
      );
      await within(dialog).findByLabelText('KTV A1');
      const nameInput = within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/);
      fireEvent.change(nameInput, { target: { value: 'Nhóm Continue M3' } });
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
        CANDIDATES_A[0]!.full_name,
      );
      fireEvent.click(within(dialog).getByLabelText('KTV A1'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      const reloadBtn = await within(dialog).findByRole('button', { name: 'Tải lại' });
      expectSafe(
        within(dialog).queryByRole('button', { name: 'Tải bản mới' }) === null,
        'M3 continue malformed must not enable Load latest',
      );
      expectSafe(
        within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        'M3 continue malformed must keep Save disabled',
      );
      expectSafe(
        nameInput.value === 'Nhóm Continue M3',
        'M3 continue malformed must keep user draft',
      );

      const putsBeforeReload = requests.filter((r) => r.method === 'PUT').length;
      listMode = 'good2';
      fireEvent.click(reloadBtn);
      const loadBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      await waitForSafe(() => !loadBtn.disabled, 'M3 continue Reload recovers with usable v2');
      expectSafe(
        requests.filter((r) => r.method === 'PUT').length === putsBeforeReload,
        'M3 continue Reload sends 0 PUT',
      );
    });

    it('M4 (Teams): stale pre-write GET in flight at staleTime 0 is cancelled on STALE_VERSION and exactly 1 fresh GET runs', async () => {
      const teamV1 = makeTeam({ id: 501, name: 'Nhóm Cũ V1', version: 1 });
      const teamV2 = makeTeam({ id: 501, name: 'Nhóm Mới V2', version: 2 });
      const staleBgGet = createDeferred<TeamDto[]>();
      const freshConflictGet = createDeferred<TeamDto[]>();
      let getCount = 0;
      const requests: Array<{ method: string; path: string }> = [];

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        requests.push({ method, path: reqPath });
        if (method === 'GET' && reqPath === '/me/preferences') return Promise.resolve(DEFAULT_PREF);
        if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
        if (method === 'GET' && reqPath === '/teams') {
          getCount += 1;
          if (getCount === 1) return Promise.resolve([teamV1]);
          if (getCount === 2) return staleBgGet.promise;
          return freshConflictGet.promise;
        }
        if (method === 'GET' && reqPath === '/teams/candidates')
          return Promise.resolve(CANDIDATES_A);
        if (method === 'PUT' && reqPath === '/teams/501') {
          return Promise.reject(
            new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
          );
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await screen.findByTestId('team-row-501');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm Cũ V1' }));
      const dialog = await screen.findByRole('dialog');
      await within(dialog).findByLabelText('KTV A1');

      // Capture onSubmit while settled, then start a slow pre-write background GET (call #2) returning v1.
      const capturedSubmit = modalSpyState.latestProps!.onSubmit;
      const openSeq = modalSpyState.latestProps!.target!.openSeq;
      act(() => {
        void qc.refetchQueries({ queryKey: teamsKeys.listTeams(3), exact: true });
      });
      await waitForSafe(() => getCount === 2, 'M4 Teams pre-write background GET started');

      // Trigger PUT via direct submit? Note: liveSettled checks fetchStatus==='idle', so let PUT start first, then start bg GET!
      cleanup();
      vi.restoreAllMocks();
      clearScopedWriteState();

      // Re-run cleanly: start PUT (held), start pre-write background GET while PUT is in flight, then reject PUT with STALE_VERSION.
      const putDeferred = createDeferred<TeamDto>();
      const staleBgGet2 = createDeferred<TeamDto[]>();
      const freshConflictGet2 = createDeferred<TeamDto[]>();
      let getCount2 = 0;
      let staleSignalAborted = false;

      vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
        if (method === 'GET' && reqPath === '/me/preferences') return Promise.resolve(DEFAULT_PREF);
        if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
        if (method === 'GET' && reqPath === '/teams') {
          getCount2 += 1;
          if (getCount2 === 1) return Promise.resolve([teamV1]);
          if (getCount2 === 2) {
            opts?.signal?.addEventListener('abort', () => {
              staleSignalAborted = true;
            });
            return staleBgGet2.promise;
          }
          return freshConflictGet2.promise;
        }
        if (method === 'GET' && reqPath === '/teams/candidates')
          return Promise.resolve(CANDIDATES_A);
        if (method === 'PUT' && reqPath === '/teams/501') {
          return putDeferred.promise;
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session2 = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc2 = createTestQueryClient();
      renderTeamsPage(session2, qc2);

      await screen.findByTestId('team-row-501');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm Cũ V1' }));
      const dialog2 = await screen.findByRole('dialog');
      await within(dialog2).findByLabelText('KTV A1');
      void capturedSubmit;
      void openSeq;

      fireEvent.click(within(dialog2).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(
        () =>
          within(dialog2).getByRole<HTMLButtonElement>('button', { name: 'Đang lưu...' }).disabled,
        'M4 Teams PUT in flight',
      );

      // Background GET #2 starts before PUT rejects with STALE_VERSION.
      act(() => {
        void qc2.refetchQueries({ queryKey: teamsKeys.listTeams(3), exact: true });
      });
      await waitForSafe(() => getCount2 === 2, 'M4 Teams background GET #2 in flight');
      const getsAtConflict = getCount2;

      // PUT returns STALE_VERSION -> cancels GET #2 and fires exactly 1 fresh GET (#3).
      act(() =>
        putDeferred.reject(
          new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
        ),
      );
      const loadBtn = await within(dialog2).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      await waitForSafe(() => getCount2 === getsAtConflict + 1, 'M4 Teams fresh GET #3 must fire');
      expectSafe(staleSignalAborted, 'M4 Teams stale GET #2 must be cancelled');
      expectSafe(
        loadBtn.disabled,
        'M4 Teams Load latest stays disabled while fresh GET #3 pending',
      );

      // Resolving stale GET #2 late with v1 MUST NOT enable Load latest or overwrite cache!
      act(() => staleBgGet2.resolve([teamV1]));
      await Promise.resolve();
      expectSafe(loadBtn.disabled, 'M4 Teams late stale GET #2 must never enable Load latest');
      expectSafe(getCount2 - getsAtConflict === 1, 'M4 Teams must still have exactly 1 fresh GET');

      // Resolving fresh GET #3 with v2 enables Load latest and loads v2.
      act(() => freshConflictGet2.resolve([teamV2]));
      await waitForSafe(() => !loadBtn.disabled, 'M4 Teams Load latest enables on fresh GET #3');
      fireEvent.click(loadBtn);
      await waitForSafe(
        () => within(dialog2).getByLabelText<HTMLInputElement>(/Tên nhóm/).value === 'Nhóm Mới V2',
        'M4 Teams Load latest must load v2 (never stale v1)',
      );
      expectSafe(getCount2 - getsAtConflict === 1, 'M4 Teams total fresh GETs must remain 1');
    });

    it('T10-14 (M10 Teams): GET 500 keeps full 4-field draft & disables Save with GET-only Reload; missing keeps full draft & shows only Close', async () => {
      const teamA = makeTeam({
        id: 501,
        name: 'Nhóm A T14',
        lead_user_id: 101,
        lead_full_name: CANDIDATES_A[0]!.full_name,
        members: [{ id: 103, full_name: 'KTV A1' }],
        active: true,
        version: 1,
      });
      const teamB = makeTeam({ id: 502, name: 'Nhóm B T14', version: 1 });
      let getMode: 'normal' | 'fail500' | 'missingA' = 'normal';
      const requests: Array<{ method: string; path: string }> = [];

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        requests.push({ method, path: reqPath });
        if (method === 'GET' && reqPath === '/me/preferences') return Promise.resolve(DEFAULT_PREF);
        if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
        if (method === 'GET' && reqPath === '/teams') {
          if (getMode === 'fail500') {
            return Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'server error'));
          }
          if (getMode === 'missingA') {
            return Promise.resolve([teamB]);
          }
          return Promise.resolve([teamA, teamB]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates')
          return Promise.resolve(CANDIDATES_A);
        if (method === 'PUT' && reqPath === '/teams/501') {
          return Promise.reject(
            new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
          );
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await screen.findByTestId('team-row-501');

      // 1. GET fails with 500 -> full 4-field draft preserved, Save disabled, Reload sends ONLY GET /teams (0 POST/PUT).
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm A T14' }));
      let dialog = await screen.findByRole('dialog');
      await within(dialog).findByLabelText('KTV A1');
      fireEvent.change(within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/), {
        target: { value: 'Nháp Giữ Khi 500' },
      });
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
        CANDIDATES_A[1]!.full_name,
      );
      fireEvent.click(within(dialog).getByLabelText('KTV A2'));
      fireEvent.click(within(dialog).getByLabelText('Đang hoạt động'));

      const draft500: TeamDraftSnapshot = {
        name: 'Nháp Giữ Khi 500',
        lead: CANDIDATES_A[1]!.full_name,
        candidateIds: CANDIDATES_A_IDS,
        checkedMemberIds: [103, 104],
        active: false,
      };
      const reqBeforeSave500 = requests.length;
      getMode = 'fail500';
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      const reloadBtn = await within(dialog).findByRole('button', { name: 'Tải lại' });
      expectSafe(
        (dialog.textContent ?? '').includes('Chưa tải được bản mới.'),
        'T10-14 GET 500 must show latestFailed message',
      );
      expectTeamDraft(dialog, draft500, 'M10 GET 500 draft');
      expectSafe(
        within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        'M10 GET 500 must keep Save disabled',
      );
      expect(requests.slice(reqBeforeSave500)).toStrictEqual([
        { method: 'PUT', path: '/teams/501' },
        { method: 'GET', path: '/teams' },
      ]);

      const reqCountBeforeReload = requests.length;
      getMode = 'normal';
      fireEvent.click(reloadBtn);

      await within(dialog).findByRole('button', { name: 'Tải bản mới' });
      expect(requests.slice(reqCountBeforeReload)).toStrictEqual([
        { method: 'GET', path: '/teams' },
      ]);
      expectTeamDraft(dialog, draft500, 'M10 Reload before Load latest draft');

      // 2. Missing record -> full 4-field draft preserved, Save disabled, NO Reload & NO Load latest, only Close available.
      fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
      await waitForSafe(() => screen.queryByRole('dialog') === null, 'T10-14 modal closes');

      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm A T14' }));
      dialog = await screen.findByRole('dialog');
      await within(dialog).findByLabelText('KTV A1');
      fireEvent.change(within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/), {
        target: { value: 'Nháp Giữ Khi Mất' },
      });
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
        CANDIDATES_A[1]!.full_name,
      );
      fireEvent.click(within(dialog).getByLabelText('KTV Chung AB'));
      fireEvent.click(within(dialog).getByLabelText('Đang hoạt động'));

      const draftMissing: TeamDraftSnapshot = {
        name: 'Nháp Giữ Khi Mất',
        lead: CANDIDATES_A[1]!.full_name,
        candidateIds: CANDIDATES_A_IDS,
        checkedMemberIds: [103, 199],
        active: false,
      };
      const reqBeforeSaveMissing = requests.length;
      getMode = 'missingA';
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await waitForSafe(
        () =>
          (dialog.textContent ?? '').includes('Bản ghi này không còn trong danh sách đang xem.'),
        'T10-14 missing must show missing alert',
      );
      expectTeamDraft(dialog, draftMissing, 'M10 missing draft');
      expectSafe(
        within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        'M10 missing must keep Save disabled',
      );
      expectSafe(
        within(dialog).queryByRole('button', { name: 'Tải lại' }) === null &&
          within(dialog).queryByRole('button', { name: 'Tải bản mới' }) === null &&
          within(dialog).queryByRole('button', { name: 'Hủy' }) === null,
        'M10 missing must offer neither Reload nor Load latest nor Cancel',
      );
      expect(requests.slice(reqBeforeSaveMissing)).toStrictEqual([
        { method: 'PUT', path: '/teams/501' },
        { method: 'GET', path: '/teams' },
      ]);
      const closeButtons = within(dialog).getAllByRole('button', { name: 'Đóng' });
      expectSafe(closeButtons.length >= 2, 'T10-14 missing must show Close footer button');
      const reqBeforeClose = requests.length;
      fireEvent.click(closeButtons[closeButtons.length - 1]!);
      await waitForSafe(
        () => screen.queryByRole('dialog') === null,
        'T10-14 missing Close closes modal',
      );
      expect(requests.slice(reqBeforeClose)).toStrictEqual([]);
    });

    const setupM9M14TeamsHarness = () => {
      const teamA = makeTeam({
        id: 501,
        name: 'Nhóm A M9',
        lead_user_id: 101,
        lead_full_name: CANDIDATES_A[0]!.full_name,
        members: [{ id: 103, full_name: 'KTV A1' }],
        active: true,
        version: 1,
      });
      const teamB = makeTeam({
        id: 502,
        name: 'Nhóm B M9',
        lead_user_id: 101,
        lead_full_name: CANDIDATES_A[0]!.full_name,
        members: [{ id: 103, full_name: 'KTV A1' }],
        active: true,
        version: 1,
      });
      const createdTeam = makeTeam({ id: 730, name: 'Nhóm Tạo Dở M9', members: [], version: 1 });
      const state = { teamsGets: 0, denyCandidates: false, candidateGets: 0 };

      const updateDeferreds: Array<
        ReturnType<typeof createDeferred<teamMutationsModule.TeamUpdateResult>>
      > = [];
      const createDeferreds: Array<
        ReturnType<typeof createDeferred<teamMutationsModule.TeamCreateResult>>
      > = [];

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        if (method === 'GET' && reqPath === '/me/preferences') return Promise.resolve(DEFAULT_PREF);
        if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
        if (method === 'GET' && reqPath === '/teams') {
          state.teamsGets += 1;
          return Promise.resolve([teamA, teamB, createdTeam]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          state.candidateGets += 1;
          if (state.denyCandidates) {
            return Promise.reject(new ApiRequestError(403, 'FORBIDDEN', 'denied candidates'));
          }
          return Promise.resolve(CANDIDATES_A);
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();

      vi.spyOn(teamMutationsModule, 'useTeamMutations').mockReturnValue({
        deps: {
          queryClient: qc,
          getScopeGeneration: () => 0,
          isSessionReady: () => true,
          refreshSession: () =>
            Promise.resolve(makeMe({ id: 3, permissions: ['team.view', 'team.manage'] })),
        },
        scopeGenAtRender: 0,
        syncState: { phase: 'idle' },
        create: vi.fn(() => {
          const d = createDeferred<teamMutationsModule.TeamCreateResult>();
          createDeferreds.push(d);
          return d.promise;
        }),
        update: vi.fn(() => {
          const d = createDeferred<teamMutationsModule.TeamUpdateResult>();
          updateDeferreds.push(d);
          return d.promise;
        }),
        retrySessionRefresh: vi.fn(),
        acknowledgeReload: vi.fn(),
      });

      const editAllFourTeamFields = (dialog: HTMLElement, nextName: string): TeamDraftSnapshot => {
        fireEvent.change(within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/), {
          target: { value: nextName },
        });
        selectMantineOption(
          within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
          CANDIDATES_A[1]!.full_name,
        );
        fireEvent.click(within(dialog).getByLabelText('KTV A2'));
        fireEvent.click(within(dialog).getByLabelText('Đang hoạt động'));
        return {
          name: nextName,
          lead: CANDIDATES_A[1]!.full_name,
          candidateIds: CANDIDATES_A_IDS,
          checkedMemberIds: [103, 104],
          active: false,
        };
      };

      renderTeamsPage(session, qc);
      return {
        teamA,
        teamB,
        createdTeam,
        state,
        qc,
        updateDeferreds,
        createDeferreds,
        editAllFourTeamFields,
      };
    };

    it('T10-14a (M9 Teams): late PUT error from closed A (STALE_VERSION & CONFLICT) does not touch open B', async () => {
      const { state, updateDeferreds, editAllFourTeamFields } = setupM9M14TeamsHarness();
      await screen.findByTestId('team-row-501');

      for (const err of [
        new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
        new ApiRequestError(409, 'CONFLICT', 'conflict', { user_id: 103 }),
      ]) {
        fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm A M9' }));
        const dialogA = await screen.findByRole('dialog');
        await within(dialogA).findByLabelText('KTV A1');
        const beforeUpdates = updateDeferreds.length;
        fireEvent.click(within(dialogA).getByRole('button', { name: 'Lưu' }));
        const pendingA = takeSingleNewDeferred(updateDeferreds, beforeUpdates, 'M9 edit A');

        fireEvent.click(within(dialogA).getByRole('button', { name: 'Hủy' }));
        await waitForSafe(() => screen.queryByRole('dialog') === null, 'M9 modal A closed');
        fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm B M9' }));
        const dialogB = await screen.findByRole('dialog');
        await within(dialogB).findByLabelText('KTV A1');
        const expectedB = editAllFourTeamFields(dialogB, 'Nháp B Đủ 4 Ô');

        const getsBefore = state.teamsGets;
        await act(async () => {
          pendingA.resolve({ status: 'error', error: err });
          await pendingA.promise;
        });

        expectSafe(screen.queryByRole('dialog') !== null, 'M9 modal B stays open');
        expectTeamDraft(dialogB, expectedB, 'M9 modal B all 4 fields untouched');
        expectSafe(dialogAlerts(dialogB).length === 0, 'M9 modal B has 0 alerts');
        expectSafe(state.teamsGets === getsBefore, 'M9 late A error fires 0 extra GET');

        fireEvent.click(within(dialogB).getByRole('button', { name: 'Hủy' }));
        await waitForSafe(() => screen.queryByRole('dialog') === null, 'M9 modal B closed');
      }
    });

    it('T10-14b (M9 Teams): late PUT error from closed A does not touch reopened same team A', async () => {
      const { state, updateDeferreds, editAllFourTeamFields } = setupM9M14TeamsHarness();
      await screen.findByTestId('team-row-501');

      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm A M9' }));
      const dialogAFirst = await screen.findByRole('dialog');
      await within(dialogAFirst).findByLabelText('KTV A1');
      const beforeSameUpdates = updateDeferreds.length;
      fireEvent.click(within(dialogAFirst).getByRole('button', { name: 'Lưu' }));
      const pendingSameA = takeSingleNewDeferred(updateDeferreds, beforeSameUpdates, 'M9 same A');

      fireEvent.click(within(dialogAFirst).getByRole('button', { name: 'Hủy' }));
      await waitForSafe(() => screen.queryByRole('dialog') === null, 'M9 first A closed');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm A M9' }));
      const dialogASecond = await screen.findByRole('dialog');
      await within(dialogASecond).findByLabelText('KTV A1');
      const expectedSameA = editAllFourTeamFields(dialogASecond, 'Nháp A Mở Lại 4 Ô');

      const getsBeforeSame = state.teamsGets;
      await act(async () => {
        pendingSameA.resolve({
          status: 'error',
          error: new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
        });
        await pendingSameA.promise;
      });
      expectTeamDraft(dialogASecond, expectedSameA, 'M9 reopened same A all 4 fields untouched');
      expectSafe(dialogAlerts(dialogASecond).length === 0, 'M9 reopened same A has 0 alerts');
      expectSafe(state.teamsGets === getsBeforeSame, 'M9 late same A error fires 0 extra GET');
      fireEvent.click(within(dialogASecond).getByRole('button', { name: 'Hủy' }));
      await waitForSafe(() => screen.queryByRole('dialog') === null, 'M9 reopened A closed');
    });

    it('T10-14c (M9 Teams): late create and late continue-members PUT from closed dialog do not touch open B', async () => {
      const { createdTeam, state, updateDeferreds, createDeferreds, editAllFourTeamFields } =
        setupM9M14TeamsHarness();
      await screen.findByTestId('team-row-501');

      // 1. Create path — hold create, close, open B and edit ALL 4 fields, settle old create.
      fireEvent.click(screen.getByRole('button', { name: 'Tạo nhóm' }));
      const createDialog1 = await screen.findByRole('dialog');
      selectMantineOption(
        within(createDialog1).getByRole('combobox', { name: /Trạm dịch vụ/ }),
        'Trạm Con A',
      );
      await within(createDialog1).findByLabelText('KTV A1');
      fireEvent.change(within(createDialog1).getByLabelText(/Tên nhóm/), {
        target: { value: 'Nhóm Tạo M9' },
      });
      selectMantineOption(
        within(createDialog1).getByRole('combobox', { name: /Trưởng nhóm/ }),
        CANDIDATES_A[0]!.full_name,
      );
      fireEvent.click(within(createDialog1).getByLabelText('KTV A1'));
      const beforeCreates1 = createDeferreds.length;
      fireEvent.click(within(createDialog1).getByRole('button', { name: 'Lưu' }));
      const pendingCreate = takeSingleNewDeferred(createDeferreds, beforeCreates1, 'M9 create');

      fireEvent.click(within(createDialog1).getByRole('button', { name: 'Hủy' }));
      await waitForSafe(() => screen.queryByRole('dialog') === null, 'M9 create closed');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm B M9' }));
      const dialogBForCreate = await screen.findByRole('dialog');
      await within(dialogBForCreate).findByLabelText('KTV A1');
      const expectedBCreate = editAllFourTeamFields(
        dialogBForCreate,
        'Nháp B 4 Ô Khi Tạo Dở Về Muộn',
      );

      await act(async () => {
        pendingCreate.resolve({
          status: 'succeeded',
          data: {
            kind: 'created_without_members',
            team: createdTeam,
            error: new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
          },
          writeCompletedAt: Date.now(),
        });
        await pendingCreate.promise;
      });
      expectTeamDraft(
        dialogBForCreate,
        expectedBCreate,
        'M9 late created_without_members must not touch B all 4 fields',
      );
      expectSafe(
        dialogAlerts(dialogBForCreate).length === 0,
        'M9 late created_without_members must not show alert on B',
      );
      expectSafe(
        modalSpyState.latestProps?.partialCreatedTeam === null,
        'M9 late created_without_members must not overwrite partial on B',
      );
      fireEvent.click(within(dialogBForCreate).getByRole('button', { name: 'Hủy' }));
      await waitForSafe(() => screen.queryByRole('dialog') === null, 'M9 dialogBForCreate closed');

      // 2. Continue-members PUT held, closed, open B and edit ALL 4 fields, then settle late continue-members.
      fireEvent.click(screen.getByRole('button', { name: 'Tạo nhóm' }));
      const createDialog2 = await screen.findByRole('dialog');
      selectMantineOption(
        within(createDialog2).getByRole('combobox', { name: /Trạm dịch vụ/ }),
        'Trạm Con A',
      );
      await within(createDialog2).findByLabelText('KTV A1');
      fireEvent.change(within(createDialog2).getByLabelText(/Tên nhóm/), {
        target: { value: 'Nhóm Tạo Dở M9' },
      });
      selectMantineOption(
        within(createDialog2).getByRole('combobox', { name: /Trưởng nhóm/ }),
        CANDIDATES_A[0]!.full_name,
      );
      fireEvent.click(within(createDialog2).getByLabelText('KTV A1'));
      const beforeCreates2 = createDeferreds.length;
      fireEvent.click(within(createDialog2).getByRole('button', { name: 'Lưu' }));
      const pendingCreate2 = takeSingleNewDeferred(createDeferreds, beforeCreates2, 'M9 create2');
      await act(async () => {
        pendingCreate2.resolve({
          status: 'succeeded',
          data: {
            kind: 'created_without_members',
            team: createdTeam,
            error: new ApiRequestError(409, 'CONFLICT', 'conflict', { user_id: 103 }),
          },
          writeCompletedAt: Date.now(),
        });
        await pendingCreate2.promise;
      });
      await waitForSafe(
        () => modalSpyState.latestProps?.partialCreatedTeam?.id === createdTeam.id,
        'M9 entered continue-members mode',
      );
      const beforeContinueUpdates = updateDeferreds.length;
      fireEvent.click(within(createDialog2).getByRole('button', { name: 'Lưu' }));
      const pendingContinue = takeSingleNewDeferred(
        updateDeferreds,
        beforeContinueUpdates,
        'M9 continue-members',
      );

      fireEvent.click(within(createDialog2).getByRole('button', { name: 'Hủy' }));
      await waitForSafe(() => screen.queryByRole('dialog') === null, 'M9 continue-members closed');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm B M9' }));
      const dialogBForContinue = await screen.findByRole('dialog');
      await within(dialogBForContinue).findByLabelText('KTV A1');
      const expectedBContinue = editAllFourTeamFields(
        dialogBForContinue,
        'Nháp B 4 Ô Khi Continue Về Muộn',
      );

      const getsBeforeContinue = state.teamsGets;
      await act(async () => {
        pendingContinue.resolve({
          status: 'error',
          error: new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
        });
        await pendingContinue.promise;
      });
      expectTeamDraft(
        dialogBForContinue,
        expectedBContinue,
        'M9 late continue-members must not touch B all 4 fields',
      );
      expectSafe(
        dialogAlerts(dialogBForContinue).length === 0,
        'M9 late continue-members STALE_VERSION must not show alert on B',
      );
      expectSafe(
        state.teamsGets === getsBeforeContinue,
        'M9 late continue-members STALE_VERSION fires 0 extra GET',
      );
      fireEvent.click(within(dialogBForContinue).getByRole('button', { name: 'Hủy' }));
      await waitForSafe(
        () => screen.queryByRole('dialog') === null,
        'M9 dialogBForContinue closed',
      );
    });

    it('T10-14d (M14 Teams): stale onLatestLoaded, onCandidatesDenied, and onCandidatesRetry from closed A do not touch B on same station', async () => {
      const { teamA, teamB, state, qc, updateDeferreds, editAllFourTeamFields } =
        setupM9M14TeamsHarness();
      await screen.findByTestId('team-row-501');

      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm A M9' }));
      const dialogA1 = await screen.findByRole('dialog');
      await within(dialogA1).findByLabelText('KTV A1');
      const staleOnLatestLoadedA = modalSpyState.latestProps!.onLatestLoaded;
      const staleOnCandidatesDeniedA = modalSpyState.latestProps!.onCandidatesDenied!;
      const staleOnCandidatesRetryA = modalSpyState.latestProps!.onCandidatesRetry!;
      fireEvent.click(within(dialogA1).getByRole('button', { name: 'Hủy' }));
      await waitForSafe(() => screen.queryByRole('dialog') === null, 'M14 modal A closed');

      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm B M9' }));
      const dialogB14 = await screen.findByRole('dialog');
      await within(dialogB14).findByLabelText('KTV A1');
      const expectedB14 = editAllFourTeamFields(dialogB14, 'Nháp B M14 4 Ô');

      // 1. Stale onCandidatesDenied from A must NOT lock B's candidates or Save.
      act(() => {
        staleOnCandidatesDeniedA(STATION_A.id);
      });
      expectSafe(
        !within(dialogB14).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        'M14 stale onCandidatesDenied from A must not disable Save on B',
      );
      expectSafe(
        within(dialogB14).queryByLabelText('KTV A1') !== null,
        'M14 stale onCandidatesDenied from A must not hide candidates on B',
      );
      const beforeB14Updates = updateDeferreds.length;
      fireEvent.click(within(dialogB14).getByRole('button', { name: 'Lưu' }));
      const pendingB14 = takeSingleNewDeferred(updateDeferreds, beforeB14Updates, 'M14 edit B');
      await act(async () => {
        pendingB14.resolve({
          status: 'error',
          error: new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
        });
        await pendingB14.promise;
      });
      await within(dialogB14).findByRole('button', { name: 'Tải bản mới' });

      // 2. Stale onLatestLoaded from A must NOT clear conflict or touch B's 4 fields.
      const getsBeforeStaleCallback = state.teamsGets;
      act(() => {
        staleOnLatestLoadedA(teamA);
        staleOnLatestLoadedA(teamB);
      });
      expectSafe(
        within(dialogB14).queryByRole('button', { name: 'Tải bản mới' }) !== null,
        'M14 stale onLatestLoaded from A must not clear conflict on B',
      );
      expectTeamDraft(dialogB14, expectedB14, 'M14 stale onLatestLoaded B draft');
      expectSafe(state.teamsGets === getsBeforeStaleCallback, 'M14 stale callback triggers 0 GET');

      fireEvent.click(within(dialogB14).getByRole('button', { name: 'Hủy' }));
      await waitForSafe(() => screen.queryByRole('dialog') === null, 'M14 modal B14 closed');

      // 3. Reverse direction: B gets real 403 on candidates (denied), then stale onCandidatesRetry from A must NOT clear B's denied state.
      state.denyCandidates = true;
      qc.removeQueries({ queryKey: orgKeys.listCandidates(3, { station_id: STATION_A.id }) });
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm B M9' }));
      const dialogBDenied = await screen.findByRole('dialog');
      await waitForSafe(
        () =>
          (dialogBDenied.textContent ?? '').includes('Không tải được danh sách ứng viên') &&
          within(dialogBDenied).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        'M14 B must enter candidates-denied state',
      );
      const candidateGetsBeforeStaleRetry = state.candidateGets;
      act(() => {
        staleOnCandidatesRetryA(STATION_A.id);
      });
      expectSafe(
        (dialogBDenied.textContent ?? '').includes('Không tải được danh sách ứng viên') &&
          within(dialogBDenied).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        'M14 stale onCandidatesRetry from A must not clear B denied state',
      );
      expectSafe(
        state.candidateGets === candidateGetsBeforeStaleRetry,
        'M14 stale onCandidatesRetry from A must trigger 0 candidate GETs',
      );
    });

    it('T10-15 [Hồi quy] (M10): 409 CONFLICT shows old error alert with Save enabled (0 GET); STALE_VERSION shows exactly 1 alert (ConflictAlert) with Save disabled (1 GET) and preserves full draft', async () => {
      const team = makeTeam({
        id: 501,
        name: 'Nhóm T15',
        lead_user_id: 101,
        lead_full_name: CANDIDATES_A[0]!.full_name,
        members: [{ id: 103, full_name: 'KTV A1' }],
        active: true,
        version: 1,
      });
      let nextError: ApiRequestError = new ApiRequestError(409, 'CONFLICT', 'conflict', {
        user_id: 104,
      });
      const requests: Array<{ method: string; path: string }> = [];

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        requests.push({ method, path: reqPath });
        if (method === 'GET' && reqPath === '/me/preferences') return Promise.resolve(DEFAULT_PREF);
        if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
        if (method === 'GET' && reqPath === '/teams') return Promise.resolve([team]);
        if (method === 'GET' && reqPath === '/teams/candidates')
          return Promise.resolve(CANDIDATES_A);
        if (method === 'PUT' && reqPath === '/teams/501') return Promise.reject(nextError);
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      await screen.findByTestId('team-row-501');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm T15' }));
      const dialog = await screen.findByRole('dialog');
      await within(dialog).findByLabelText('KTV A1');

      fireEvent.change(within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/), {
        target: { value: 'Nháp T15 Đủ 4 Ô' },
      });
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
        CANDIDATES_A[1]!.full_name,
      );
      fireEvent.click(within(dialog).getByLabelText('KTV A2'));
      fireEvent.click(within(dialog).getByLabelText('Đang hoạt động'));

      const draftT15: TeamDraftSnapshot = {
        name: 'Nháp T15 Đủ 4 Ô',
        lead: CANDIDATES_A[1]!.full_name,
        candidateIds: CANDIDATES_A_IDS,
        checkedMemberIds: [103, 104],
        active: false,
      };

      const saveBtn = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
      const reqBeforeConflict = requests.length;
      fireEvent.click(saveBtn);

      await waitForSafe(
        () =>
          (dialog.textContent ?? '').includes('Thao tác không phù hợp với trạng thái hiện tại.'),
        'T10-15 CONFLICT must show legacy error message',
      );
      expectSafe(
        within(dialog).queryByRole('button', { name: 'Tải bản mới' }) === null,
        'T10-15 CONFLICT must not show ConflictAlert',
      );
      expectSafe(!saveBtn.disabled, 'T10-15 CONFLICT must keep Save enabled');
      expectTeamDraft(dialog, draftT15, 'T10-15 CONFLICT draft');
      expect(requests.slice(reqBeforeConflict)).toStrictEqual([
        { method: 'PUT', path: '/teams/501' },
      ]);

      // Next save returns STALE_VERSION -> EXACTLY 1 alert (ConflictAlert), old error gone, Save disabled, 1 PUT + 1 GET.
      const reqBeforeStale = requests.length;
      nextError = new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 });
      fireEvent.click(saveBtn);

      await within(dialog).findByRole('button', { name: 'Tải bản mới' });
      expectSafe(
        dialogAlerts(dialog).length === 1,
        'T10-15 STALE_VERSION must render exactly 1 alert',
      );
      expectSafe(
        !(dialog.textContent ?? '').includes('Thao tác không phù hợp với trạng thái hiện tại.'),
        'T10-15 STALE_VERSION must clear legacy CONFLICT alert',
      );
      expectSafe(saveBtn.disabled, 'T10-15 STALE_VERSION must disable Save');
      expectTeamDraft(dialog, draftT15, 'T10-15 STALE_VERSION draft');
      expect(requests.slice(reqBeforeStale)).toStrictEqual([
        { method: 'PUT', path: '/teams/501' },
        { method: 'GET', path: '/teams' },
      ]);
    });

    it('T10-18: creating a team while filtering another station when member PUT gets STALE_VERSION resets filter to all, shows loading then Load latest, never missing', async () => {
      const createdAtA = makeTeam({
        id: 790,
        station_id: STATION_A.id,
        name: 'Nhóm T18',
        lead_user_id: 101,
        members: [],
        version: 1,
      });
      const latestAtA = makeTeam({
        ...createdAtA,
        name: 'Nhóm T18 Bản 2',
        members: [{ id: 104, full_name: 'KTV A2' }],
        version: 2,
      });
      const allListDeferred = createDeferred<TeamDto[]>();
      let allListAfterCreateRequested = false;
      let created = false;

      vi.spyOn(http, 'request').mockImplementation((method, reqPath, opts) => {
        if (method === 'GET' && reqPath === '/me/preferences') return Promise.resolve(DEFAULT_PREF);
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A, STATION_B]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          const sid = opts?.query?.['station_id'];
          if (sid === STATION_B.id) {
            return Promise.resolve([]);
          }
          if (created) {
            allListAfterCreateRequested = true;
            return allListDeferred.promise;
          }
          return Promise.resolve([]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          const sid = opts?.query?.['station_id'];
          return Promise.resolve(sid === STATION_B.id ? CANDIDATES_B : CANDIDATES_A);
        }
        if (method === 'POST' && reqPath === '/teams') {
          created = true;
          return Promise.resolve(createdAtA);
        }
        if (method === 'PUT' && reqPath === '/teams/790') {
          return Promise.reject(
            new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
          );
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      renderTeamsPage(session, qc);

      const pageFilter = await screen.findByRole<HTMLInputElement>('combobox', {
        name: 'Lọc theo trạm',
      });
      await waitForSafe(() => !pageFilter.disabled, 'T10-18 filter enabled');
      selectMantineOption(pageFilter, 'Trạm Con B');
      await waitForSafe(
        () =>
          pageFilter.value === 'Trạm Con B' &&
          !screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo nhóm' }).disabled,
        'T10-18 station B filter applied',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Tạo nhóm' }));
      const dialog = await screen.findByRole('dialog');
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
        'Trạm Con A',
      );
      await within(dialog).findByLabelText('KTV A1');
      fireEvent.change(within(dialog).getByLabelText(/Tên nhóm/), {
        target: { value: 'Nhóm T18' },
      });
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
        CANDIDATES_A[0]!.full_name,
      );
      fireEvent.click(within(dialog).getByLabelText('KTV A1'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await waitForSafe(
        () => pageFilter.value === 'Tất cả trạm trong phạm vi' && allListAfterCreateRequested,
        'T10-18 filter resets to all and fetches all teams',
      );
      const loadLatestBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      expectSafe(loadLatestBtn.disabled, 'T10-18 Load latest disabled while loading');
      expectSafe(
        !(dialog.textContent ?? '').includes('Bản ghi này không còn trong danh sách đang xem.'),
        'T10-18 must never show missing while all-stations list is loading',
      );

      act(() => allListDeferred.resolve([latestAtA]));
      await waitForSafe(() => !loadLatestBtn.disabled, 'T10-18 Load latest enabled');
      expectSafe(
        !(dialog.textContent ?? '').includes('Bản ghi này không còn trong danh sách đang xem.'),
        'T10-18 must not show missing after load',
      );
      fireEvent.click(loadLatestBtn);
      await waitForSafe(
        () =>
          within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/).value === 'Nhóm T18 Bản 2',
        'T10-18 loaded v2 name',
      );
    });

    it.each([403, 404] as const)(
      'T10-19a (M1): HTTP %i closes modal, wipes user names, and blocks writes on regular partial error and post-Load-latest idle',
      async (status) => {
        const denial = new ApiRequestError(
          status,
          status === 403 ? 'FORBIDDEN' : 'NOT_FOUND',
          'denied',
        );
        const createdTeam = makeTeam({
          id: 795,
          station_id: STATION_A.id,
          name: 'Nhóm T19',
          lead_user_id: 101,
          lead_full_name: CANDIDATES_A[0]!.full_name,
          members: [],
          version: 1,
        });
        const latestV2 = makeTeam({
          ...createdTeam,
          name: 'Nhóm T19 V2',
          members: [{ id: 104, full_name: 'KTV A2' }],
          version: 2,
        });

        // Moment 1: POST succeeds, PUT returns CONFLICT (NOT STALE_VERSION), GET /teams returns 403/404 -> closes modal!
        {
          let denyList = false;
          const writes: Array<{ method: string; path: string }> = [];
          vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
            if (method === 'POST' || method === 'PUT') {
              writes.push({ method, path: reqPath });
            }
            if (method === 'GET' && reqPath === '/me/preferences')
              return Promise.resolve(DEFAULT_PREF);
            if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
            if (method === 'GET' && reqPath === '/teams') {
              return denyList ? Promise.reject(denial) : Promise.resolve([]);
            }
            if (method === 'GET' && reqPath === '/teams/candidates')
              return Promise.resolve(CANDIDATES_A);
            if (method === 'POST' && reqPath === '/teams') return Promise.resolve(createdTeam);
            if (method === 'PUT' && reqPath === '/teams/795') {
              denyList = true;
              return Promise.reject(
                new ApiRequestError(409, 'CONFLICT', 'conflict', { user_id: 103 }),
              );
            }
            return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
          });

          const session = createFakeSession({
            me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
          });
          const qc = createTestQueryClient();
          renderTeamsPage(session, qc);

          const createBtn = await screen.findByRole<HTMLButtonElement>('button', {
            name: 'Tạo nhóm',
          });
          await waitForSafe(() => !createBtn.disabled, 'M1-1 create enabled');
          fireEvent.click(createBtn);
          const dialog = await screen.findByRole('dialog');
          selectMantineOption(
            within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
            'Trạm Con A',
          );
          await within(dialog).findByLabelText('KTV A1');
          fireEvent.change(within(dialog).getByLabelText(/Tên nhóm/), {
            target: { value: 'Nhóm T19' },
          });
          selectMantineOption(
            within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
            CANDIDATES_A[0]!.full_name,
          );
          fireEvent.click(within(dialog).getByLabelText('KTV A1'));
          const capturedSubmit = modalSpyState.latestProps!.onSubmit;
          const openSeq = modalSpyState.latestProps!.target!.openSeq;
          fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

          await waitForSafe(
            () => screen.queryByRole('dialog') === null,
            'M1-1 denial after CONFLICT partial create must close modal',
          );
          expectNoCandidateNamesOnScreen('M1-1 no user names may remain on screen');
          const writesBefore = writes.length;
          await act(async () => {
            await capturedSubmit({
              kind: 'continue-members',
              openSeq,
              stationSelectionSeq: 1,
              createdTeam,
              input: {
                name: 'Nhóm T19',
                lead_user_id: 101,
                active: true,
                member_ids: [103],
                base_version: 1,
              },
            });
          });
          expectSafe(
            writes.length === writesBefore,
            'M1-1 closed modal callback must send 0 writes',
          );

          cleanup();
          vi.restoreAllMocks();
          clearScopedWriteState();
        }

        // Moment 2: continue-members loaded latest (conflict cleared -> idle), then background GET returns 403/404 -> closes modal!
        {
          let denyList = false;
          let created = false;
          const writes: Array<{ method: string; path: string }> = [];
          vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
            if (method === 'POST' || method === 'PUT') {
              writes.push({ method, path: reqPath });
            }
            if (method === 'GET' && reqPath === '/me/preferences')
              return Promise.resolve(DEFAULT_PREF);
            if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
            if (method === 'GET' && reqPath === '/teams') {
              if (denyList) return Promise.reject(denial);
              return Promise.resolve(created ? [latestV2] : []);
            }
            if (method === 'GET' && reqPath === '/teams/candidates')
              return Promise.resolve(CANDIDATES_A);
            if (method === 'POST' && reqPath === '/teams') {
              created = true;
              return Promise.resolve(createdTeam);
            }
            if (method === 'PUT' && reqPath === '/teams/795') {
              return Promise.reject(
                new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
              );
            }
            return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
          });

          const session = createFakeSession({
            me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
          });
          const qc = createTestQueryClient();
          renderTeamsPage(session, qc);

          const createBtn = await screen.findByRole<HTMLButtonElement>('button', {
            name: 'Tạo nhóm',
          });
          await waitForSafe(() => !createBtn.disabled, 'M1-2 create enabled');
          fireEvent.click(createBtn);
          const dialog = await screen.findByRole('dialog');
          selectMantineOption(
            within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
            'Trạm Con A',
          );
          await within(dialog).findByLabelText('KTV A1');
          fireEvent.change(within(dialog).getByLabelText(/Tên nhóm/), {
            target: { value: 'Nhóm T19' },
          });
          selectMantineOption(
            within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
            CANDIDATES_A[0]!.full_name,
          );
          fireEvent.click(within(dialog).getByLabelText('KTV A1'));
          fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

          const loadBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
            name: 'Tải bản mới',
          });
          await waitForSafe(() => !loadBtn.disabled, 'M1-2 Load latest enabled');
          fireEvent.click(loadBtn);
          await waitForSafe(
            () => within(dialog).queryByRole('button', { name: 'Tải bản mới' }) === null,
            'M1-2 conflict cleared to idle',
          );

          // Now background GET returns 403/404 while modal is in idle continue-members!
          const writesBefore = writes.length;
          denyList = true;
          await act(async () => {
            await qc.refetchQueries({ queryKey: teamsKeys.listTeams(3), exact: true });
          });
          await waitForSafe(
            () => screen.queryByRole('dialog') === null,
            'M1-2 background denial after Load latest must close continue-members modal',
          );
          expectNoCandidateNamesOnScreen('M1-2 no user names may remain on screen');
          expectSafe(writes.length === writesBefore, 'M1-2 must not issue any additional write');
        }
      },
    );

    it.each([403, 404] as const)(
      'T10-19b (M1): HTTP %i closes modal, wipes user names, and blocks PUT when denial arrives before partial settles or while POST is held',
      async (status) => {
        const denial = new ApiRequestError(
          status,
          status === 403 ? 'FORBIDDEN' : 'NOT_FOUND',
          'denied',
        );
        const createdTeam = makeTeam({
          id: 795,
          station_id: STATION_A.id,
          name: 'Nhóm T19',
          lead_user_id: 101,
          lead_full_name: CANDIDATES_A[0]!.full_name,
          members: [],
          version: 1,
        });

        // Moment 3: GET /teams returns 403/404 BEFORE created_without_members settles in state -> closes modal and late partial result never re-opens data!
        {
          let denyList = false;
          const step2PutDeferred = createDeferred<TeamDto>();
          const writes: Array<{ method: string; path: string }> = [];
          vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
            if (method === 'POST' || method === 'PUT') {
              writes.push({ method, path: reqPath });
            }
            if (method === 'GET' && reqPath === '/me/preferences')
              return Promise.resolve(DEFAULT_PREF);
            if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
            if (method === 'GET' && reqPath === '/teams') {
              return denyList ? Promise.reject(denial) : Promise.resolve([]);
            }
            if (method === 'GET' && reqPath === '/teams/candidates')
              return Promise.resolve(CANDIDATES_A);
            if (method === 'POST' && reqPath === '/teams') return Promise.resolve(createdTeam);
            if (method === 'PUT' && reqPath === '/teams/795') {
              return step2PutDeferred.promise;
            }
            return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
          });

          const session = createFakeSession({
            me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
          });
          const qc = createTestQueryClient();
          renderTeamsPage(session, qc);

          const createBtn = await screen.findByRole<HTMLButtonElement>('button', {
            name: 'Tạo nhóm',
          });
          await waitForSafe(() => !createBtn.disabled, 'M1-3 create enabled');
          fireEvent.click(createBtn);
          const dialog = await screen.findByRole('dialog');
          selectMantineOption(
            within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
            'Trạm Con A',
          );
          await within(dialog).findByLabelText('KTV A1');
          fireEvent.change(within(dialog).getByLabelText(/Tên nhóm/), {
            target: { value: 'Nhóm T19' },
          });
          selectMantineOption(
            within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
            CANDIDATES_A[0]!.full_name,
          );
          fireEvent.click(within(dialog).getByLabelText('KTV A1'));
          fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

          await waitForSafe(() => writes.length === 2, 'M1-3 POST and step-2 PUT started');

          // GET /teams fails with 403/404 BEFORE step-2 PUT rejects and sets partial!
          denyList = true;
          await act(async () => {
            await qc.refetchQueries({ queryKey: teamsKeys.listTeams(3), exact: true });
          });
          await waitForSafe(
            () => screen.queryByRole('dialog') === null,
            'M1-3 denial during create must close modal immediately',
          );

          // Now step-2 PUT rejects (returning created_without_members) -> must NEVER re-open modal or render names!
          const writesBefore = writes.length;
          await act(async () => {
            step2PutDeferred.reject(
              new ApiRequestError(409, 'CONFLICT', 'conflict', { user_id: 103 }),
            );
            await Promise.resolve();
          });
          await waitForSafe(
            () => screen.queryByRole('dialog') === null,
            'M1-3 late created_without_members must not reopen modal after denial',
          );
          expectNoCandidateNamesOnScreen('M1-3 no user names may remain after late partial result');
          expectSafe(writes.length === writesBefore, 'M1-3 must not send any extra writes');

          cleanup();
          vi.restoreAllMocks();
          clearScopedWriteState();
        }

        // Moment 4: Hold POST -> GET /teams returns 403/404 -> modal closes -> release POST -> exact 1 POST, 0 PUT, 0 user names, 0 dialog!
        {
          let denyList = false;
          const postDeferred = createDeferred<TeamDto>();
          const writes: Array<{ method: string; path: string }> = [];
          vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
            if (method === 'POST' || method === 'PUT') {
              writes.push({ method, path: reqPath });
            }
            if (method === 'GET' && reqPath === '/me/preferences')
              return Promise.resolve(DEFAULT_PREF);
            if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
            if (method === 'GET' && reqPath === '/teams') {
              return denyList ? Promise.reject(denial) : Promise.resolve([]);
            }
            if (method === 'GET' && reqPath === '/teams/candidates')
              return Promise.resolve(CANDIDATES_A);
            if (method === 'POST' && reqPath === '/teams') {
              return postDeferred.promise;
            }
            return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
          });

          const session = createFakeSession({
            me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
          });
          const qc = createTestQueryClient();
          renderTeamsPage(session, qc);

          const createBtn = await screen.findByRole<HTMLButtonElement>('button', {
            name: 'Tạo nhóm',
          });
          await waitForSafe(() => !createBtn.disabled, 'M1-4 create enabled');
          fireEvent.click(createBtn);
          const dialog = await screen.findByRole('dialog');
          selectMantineOption(
            within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
            'Trạm Con A',
          );
          await within(dialog).findByLabelText('KTV A1');
          fireEvent.change(within(dialog).getByLabelText(/Tên nhóm/), {
            target: { value: 'Nhóm T19 Giữ POST' },
          });
          selectMantineOption(
            within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
            CANDIDATES_A[0]!.full_name,
          );
          fireEvent.click(within(dialog).getByLabelText('KTV A1'));
          fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

          await waitForSafe(
            () => writes.length === 1 && writes[0]?.method === 'POST',
            'M1-4 POST started and held before PUT',
          );

          // GET /teams returns 403/404 while POST is still pending -> closes modal immediately!
          denyList = true;
          await act(async () => {
            await qc.refetchQueries({ queryKey: teamsKeys.listTeams(3), exact: true });
          });
          await waitForSafe(
            () => screen.queryByRole('dialog') === null,
            'M1-4 denial during held POST must close modal immediately',
          );
          expectNoCandidateNamesOnScreen('M1-4 no user names after denial while POST held');

          // Release POST -> shouldContinue() is false -> MUST send 0 PUT, keep modal closed, 0 user names!
          await act(async () => {
            postDeferred.resolve(createdTeam);
            await Promise.resolve();
            await Promise.resolve();
          });
          await waitForSafe(
            () => screen.queryByRole('dialog') === null,
            'M1-4 modal must stay closed after POST resolves',
          );
          expect(writes).toStrictEqual([{ method: 'POST', path: '/teams' }]);
          expectNoCandidateNamesOnScreen('M1-4 no user names after POST resolves');
        }
      },
    );

    it.each([403, 404] as const)(
      'T10-19c (M1): HTTP %i closes edit modal, wipes user names, and blocks writes when conflict reload GET is denied',
      async (status) => {
        const denial = new ApiRequestError(
          status,
          status === 403 ? 'FORBIDDEN' : 'NOT_FOUND',
          'denied',
        );
        let denyList = false;
        const writes: Array<{ method: string; path: string }> = [];
        const existingTeam = makeTeam({
          id: 796,
          station_id: STATION_A.id,
          name: 'Nhóm Xung Đột T19',
          lead_user_id: 101,
          lead_full_name: CANDIDATES_A[0]!.full_name,
          members: [{ id: 103, full_name: 'KTV A1' }],
          version: 1,
        });
        vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
          if (method === 'POST' || method === 'PUT') {
            writes.push({ method, path: reqPath });
          }
          if (method === 'GET' && reqPath === '/me/preferences')
            return Promise.resolve(DEFAULT_PREF);
          if (method === 'GET' && reqPath === '/stations') return Promise.resolve([STATION_A]);
          if (method === 'GET' && reqPath === '/teams') {
            return denyList ? Promise.reject(denial) : Promise.resolve([existingTeam]);
          }
          if (method === 'GET' && reqPath === '/teams/candidates')
            return Promise.resolve(CANDIDATES_A);
          if (method === 'PUT' && reqPath === '/teams/796') {
            denyList = true;
            return Promise.reject(
              new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
            );
          }
          return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
        });

        const session = createFakeSession({
          me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
        });
        const qc = createTestQueryClient();
        renderTeamsPage(session, qc);

        await screen.findByTestId('team-row-796');
        fireEvent.click(screen.getByRole('button', { name: 'Sửa nhóm Nhóm Xung Đột T19' }));
        const dialog = await screen.findByRole('dialog');
        await within(dialog).findByLabelText('KTV A1');
        fireEvent.change(within(dialog).getByLabelText<HTMLInputElement>(/Tên nhóm/), {
          target: { value: 'Nháp Sẽ Bị Đóng Khi 403/404' },
        });
        const capturedSubmit = modalSpyState.latestProps!.onSubmit;
        const openSeq = modalSpyState.latestProps!.target!.openSeq;

        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(
          () => screen.queryByRole('dialog') === null,
          'M1-5 denial while in conflict must close modal immediately',
        );
        expectNoCandidateNamesOnScreen('M1-5 no user names may remain after conflict denial');
        const writesBeforeStaleCall = writes.length;
        await act(async () => {
          await capturedSubmit({
            kind: 'edit',
            openSeq,
            id: 796,
            stationId: STATION_A.id,
            beforeTeam: existingTeam,
            input: {
              name: 'Nháp Cũ',
              lead_user_id: 101,
              active: true,
              member_ids: [103],
              base_version: 1,
            },
          });
        });
        expectSafe(
          writes.length === writesBeforeStaleCall,
          'M1-5 closed conflict modal callback must send 0 writes',
        );
      },
    );

    it('M1 (unmount): creating team with members, holding POST, unmounting only TeamsPage (keeping session & QueryClient), then releasing POST sends 1 POST, 0 PUT, and invalidates teams list key', async () => {
      const createdTeam = makeTeam({
        id: 798,
        station_id: STATION_A.id,
        name: 'Nhóm M1 Unmount',
        lead_user_id: 101,
        lead_full_name: CANDIDATES_A[0]!.full_name,
        members: [],
        version: 1,
      });
      const postDeferred = createDeferred<TeamDto>();
      const writes: Array<{ method: string; path: string }> = [];

      vi.spyOn(http, 'request').mockImplementation((method, reqPath) => {
        if (method === 'POST' || method === 'PUT') {
          writes.push({ method, path: reqPath });
        }
        if (method === 'GET' && reqPath === '/me/preferences') {
          return Promise.resolve(DEFAULT_PREF);
        }
        if (method === 'GET' && reqPath === '/stations') {
          return Promise.resolve([STATION_A]);
        }
        if (method === 'GET' && reqPath === '/teams') {
          return Promise.resolve([]);
        }
        if (method === 'GET' && reqPath === '/teams/candidates') {
          return Promise.resolve(CANDIDATES_A);
        }
        if (method === 'POST' && reqPath === '/teams') {
          return postDeferred.promise;
        }
        if (method === 'PUT' && reqPath === '/teams/798') {
          return Promise.resolve({
            ...createdTeam,
            members: [{ id: 103, full_name: 'KTV A1' }],
            version: 2,
          });
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${reqPath}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: 3, permissions: ['team.view', 'team.manage'] }),
      });
      const qc = createTestQueryClient();
      const Wrapper = session.createWrapper(qc);
      const listKey = teamsKeys.listTeams(3);

      const renderHarness = (showPage: boolean) => (
        <I18nextProvider i18n={i18n}>
          <MantineProvider env="test" theme={vpmTheme}>
            <Wrapper>{showPage ? <TeamsPage /> : <div data-testid="other-screen" />}</Wrapper>
          </MantineProvider>
        </I18nextProvider>
      );

      const view = render(renderHarness(true));

      const createBtn = await screen.findByRole<HTMLButtonElement>('button', {
        name: 'Tạo nhóm',
      });
      await waitForSafe(() => !createBtn.disabled, 'M1 unmount create enabled');
      fireEvent.click(createBtn);
      const dialog = await screen.findByRole('dialog');
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trạm dịch vụ/ }),
        'Trạm Con A',
      );
      await within(dialog).findByLabelText('KTV A1');
      fireEvent.change(within(dialog).getByLabelText(/Tên nhóm/), {
        target: { value: 'Nhóm M1 Unmount' },
      });
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trưởng nhóm/ }),
        CANDIDATES_A[0]!.full_name,
      );
      fireEvent.click(within(dialog).getByLabelText('KTV A1'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await waitForSafe(
        () => writes.length === 1 && writes[0]?.method === 'POST',
        'M1 unmount POST started and held before PUT',
      );
      expectSafe(
        qc.getQueryState(listKey)?.isInvalidated === false,
        'M1 unmount teams list key must be fresh before POST settles',
      );

      const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

      // Unmount ONLY TeamsPage while keeping session provider & QueryClient mounted.
      view.rerender(renderHarness(false));
      await screen.findByTestId('other-screen');
      expectSafe(screen.queryByRole('dialog') === null, 'M1 unmount dialog must be unmounted');

      // Release POST -> mountedRef.current is false -> MUST send 0 PUT and still invalidate teams list key!
      await act(async () => {
        postDeferred.resolve(createdTeam);
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitForSafe(
        () => qc.getQueryState(listKey)?.isInvalidated === true,
        'M1 unmount teams list key must be marked invalidated after POST resolves',
      );
      expect(writes).toStrictEqual([{ method: 'POST', path: '/teams' }]);
      expectSafe(
        invalidateSpy.mock.calls.some((call) => {
          const arg = call[0];
          return Array.isArray(arg?.queryKey) && arg.queryKey[0] === 'teams';
        }),
        'M1 unmount must invoke invalidateQueries on teams key',
      );
    });
  });
});
