import { ActionIcon, Badge, Button, Card, Group, Select, Stack, Text, Title } from '@mantine/core';
import { IconPencil, IconPlus, IconX } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import type { TeamCandidateDto, TeamDto } from '@vpm/shared';
import { useEffect, useInsertionEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { ListStates } from '../../components/admin/ListStates';
import {
  ResponsiveRecords,
  type ResponsiveRecordAction,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { ListPreferences } from '../../components/ListPreferences';
import { orgKeys, useListStations } from '../../queries/org';
import { useListPreferences } from '../../queries/preferences';
import { teamsKeys, useListTeams, useTeamMutations } from '../../queries/teams';
import { useSession } from '../../session/useSession';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import {
  ALL_STATIONS_FILTER_VALUE,
  formatTeamDateTime,
  readSettledTeamForEdit,
  resolveTeamLeadDisplayName,
  TEAM_COLUMNS,
  type TeamColumn,
} from './team-helpers';
import { TeamFormModal, type TeamFormSubmitPayload, type TeamModalTarget } from './TeamFormModal';

const ALLOWED_FILTERS = {} as const;

export function TeamsPage() {
  const { t } = useTranslation(['teams', 'preferences', 'common', 'errors']);
  const { can } = useSession();
  const queryClient = useQueryClient();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const canManageTeams = can('team.manage');
  const { ready: sessionReady, userId } = useSessionReady({ permission: 'team.manage' });

  const mutations = useTeamMutations();
  const { syncState, acknowledgeReload, scopeGenAtRender } = mutations;

  const blockingSessionSync =
    syncState.phase === 'writing' ||
    syncState.phase === 'refreshing_session' ||
    syncState.phase === 'session_refresh_failed';

  const [selectedStationId, setSelectedStationId] = useState<number | null>(null);
  const [modalTarget, setModalTarget] = useState<TeamModalTarget | null>(null);
  const [partialCreatedTeam, setPartialCreatedTeam] = useState<TeamDto | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [savedTeamName, setSavedTeamName] = useState<string | null>(null);
  const [isSavingLocal, setIsSavingLocal] = useState(false);
  const [isRetryingSession, setIsRetryingSession] = useState(false);

  const openSeqRef = useRef(0);
  const activeModalRef = useRef<TeamModalTarget | null>(null);
  const partialCreatedTeamRef = useRef<TeamDto | null>(null);
  useInsertionEffect(() => {
    activeModalRef.current = modalTarget;
    partialCreatedTeamRef.current = partialCreatedTeam;
  }, [modalTarget, partialCreatedTeam]);

  const prefs = useListPreferences({
    screenCode: 'AD-06',
    allowedColumns: TEAM_COLUMNS,
    allowedFilters: ALLOWED_FILTERS,
    sourcesReady: true,
  });

  const stationsQuery = useListStations(sessionReady && !blockingSessionSync);
  const teamsFilterQuery = useMemo(
    () => (selectedStationId !== null ? { station_id: selectedStationId } : undefined),
    [selectedStationId],
  );
  const teamsQueryKey = useMemo(
    () => teamsKeys.listTeams(userId, teamsFilterQuery),
    [userId, teamsFilterQuery],
  );
  const teamsQuery = useListTeams(teamsFilterQuery, sessionReady && !blockingSessionSync);

  // Drop cached list immediately on 403/404 so stale rows can never resurface.
  useEffect(() => {
    if (
      teamsQuery.isError &&
      teamsQuery.error instanceof ApiRequestError &&
      (teamsQuery.error.status === 403 || teamsQuery.error.status === 404)
    ) {
      queryClient.removeQueries({ queryKey: teamsQueryKey, exact: true });
    }
  }, [teamsQuery.isError, teamsQuery.error, queryClient, teamsQueryKey]);

  const teamsQueryState = userId !== null ? queryClient.getQueryState(teamsQueryKey) : undefined;
  const isListFreshAfterWrite =
    syncState.phase === 'awaiting_reload' &&
    teamsQuery.status === 'success' &&
    !teamsQuery.isFetching &&
    teamsQueryState?.isInvalidated === false &&
    teamsQuery.dataUpdatedAt > syncState.writeCompletedAt;

  // Runs both on mount (after returning to screen) and when post-write GET settles.
  useEffect(() => {
    if (isListFreshAfterWrite) {
      acknowledgeReload(scopeGenAtRender);
    }
  }, [isListFreshAfterWrite, acknowledgeReload, scopeGenAtRender]);

  const awaitingFreshList = syncState.phase === 'awaiting_reload' && !isListFreshAfterWrite;
  const actionsLocked =
    isSavingLocal ||
    blockingSessionSync ||
    awaitingFreshList ||
    teamsQuery.isPending ||
    teamsQuery.isError;

  const stations = useMemo(() => stationsQuery.data ?? [], [stationsQuery.data]);
  const teams = useMemo(() => teamsQuery.data ?? [], [teamsQuery.data]);

  const stationsById = useMemo(
    () => new Map(stations.map((station) => [station.id, station])),
    [stations],
  );

  // Read ALREADY-LOADED candidates from cache when filtering by one station; never trigger an extra GET.
  const cachedFilterCandidates: readonly TeamCandidateDto[] | undefined =
    selectedStationId !== null && canManageTeams && userId !== null
      ? queryClient.getQueryData<TeamCandidateDto[]>(
          orgKeys.listCandidates(userId, { station_id: selectedStationId }),
        )
      : undefined;

  const stationFilterOptions = useMemo(
    () => [
      { value: ALL_STATIONS_FILTER_VALUE, label: t('teams:teams.filters.allStations') },
      ...stations.map((station) => ({
        value: String(station.id),
        label: station.name,
      })),
    ],
    [stations, t],
  );

  const columnOptions = useMemo(
    () =>
      TEAM_COLUMNS.map((col) => ({
        value: col,
        label: t(`teams:teams.columns.${col}`),
      })),
    [t],
  );

  const visibleOptionalColumns = useMemo<readonly TeamColumn[]>(() => {
    const allowed = new Set<string>(TEAM_COLUMNS);
    const filtered = prefs.columns.filter((col): col is TeamColumn => allowed.has(col));
    return filtered.length > 0 ? filtered : TEAM_COLUMNS;
  }, [prefs.columns]);

  const dash = t('teams:teams.emptyValue');

  const columns = useMemo<ResponsiveRecordColumn<TeamDto>[]>(() => {
    const nameColumn: ResponsiveRecordColumn<TeamDto> = {
      key: 'name',
      header: t('teams:teams.columns.name'),
      mobile: 'title',
      render: (team) => team.name,
    };

    const optionalMap: Record<TeamColumn, ResponsiveRecordColumn<TeamDto>> = {
      station: {
        key: 'station',
        header: t('teams:teams.columns.station'),
        mobile: 'meta',
        render: (team) => stationsById.get(team.station_id)?.name ?? dash,
      },
      lead: {
        key: 'lead',
        header: t('teams:teams.columns.lead'),
        mobile: 'meta',
        render: (team) =>
          resolveTeamLeadDisplayName(
            team,
            selectedStationId === team.station_id ? cachedFilterCandidates : undefined,
            dash,
          ),
      },
      members: {
        key: 'members',
        header: t('teams:teams.columns.members'),
        mobile: 'meta',
        render: (team) =>
          Array.isArray(team.members)
            ? t('teams:teams.memberCount', { count: team.members.length })
            : dash,
      },
      active: {
        key: 'active',
        header: t('teams:teams.columns.active'),
        mobile: 'meta',
        render: (team) => (
          <Badge variant="light" color={team.active ? 'teal' : 'gray'}>
            {team.active ? t('teams:teams.status.active') : t('teams:teams.status.inactive')}
          </Badge>
        ),
      },
      updated_at: {
        key: 'updated_at',
        header: t('teams:teams.columns.updated_at'),
        mobile: 'hidden',
        render: (team) => formatTeamDateTime(team.updated_at, dash),
      },
    };

    return [nameColumn, ...visibleOptionalColumns.map((col) => optionalMap[col])];
  }, [t, stationsById, dash, selectedStationId, cachedFilterCandidates, visibleOptionalColumns]);

  const openCreate = () => {
    if (!canManageTeams || actionsLocked) {
      return;
    }
    openSeqRef.current += 1;
    setSubmitError(null);
    setPartialCreatedTeam(null);
    setModalTarget({
      kind: 'create',
      initialStationId: selectedStationId,
      openSeq: openSeqRef.current,
    });
  };

  const openEdit = (team: TeamDto) => {
    if (!canManageTeams || actionsLocked) {
      return;
    }
    openSeqRef.current += 1;
    setSubmitError(null);
    setPartialCreatedTeam(null);
    setModalTarget({
      kind: 'edit',
      team,
      openSeq: openSeqRef.current,
      listQueryKey: teamsQueryKey,
    });
  };

  const closeModal = () => {
    if (isSavingLocal) {
      return;
    }
    openSeqRef.current += 1;
    setModalTarget(null);
    setPartialCreatedTeam(null);
    setSubmitError(null);
  };

  const rowActions = useMemo<ResponsiveRecordAction<TeamDto>[]>(() => {
    if (!canManageTeams) {
      return [];
    }
    return [
      {
        key: 'edit',
        label: t('teams:teams.actions.edit'),
        ariaLabel: (team) => t('teams:teams.actions.editTeam', { name: team.name }),
        icon: <IconPencil size={14} aria-hidden="true" />,
        disabled: () => actionsLocked,
        onClick: openEdit,
      },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManageTeams, actionsLocked, t, teamsQueryKey]);

  const editTeamSettled =
    modalTarget?.kind !== 'edit'
      ? true
      : teamsQuery.status === 'success' &&
        !teamsQuery.isFetching &&
        readSettledTeamForEdit(queryClient, modalTarget.listQueryKey, modalTarget.team.id) !==
          undefined;

  const handleModalSubmit = async (payload: TeamFormSubmitPayload) => {
    const capturedScope = scopeGenAtRender;
    const currentModal = activeModalRef.current;

    // Live scope check and open-session check immediately before issuing write.
    if (mutations.deps.getScopeGeneration() !== capturedScope) {
      return;
    }
    if (!currentModal || currentModal.openSeq !== payload.openSeq) {
      return;
    }

    if (payload.kind === 'edit') {
      if (currentModal.kind !== 'edit' || currentModal.team.id !== payload.id) {
        return;
      }
      const settledTeam = readSettledTeamForEdit(
        queryClient,
        currentModal.listQueryKey,
        payload.id,
      );
      if (!settledTeam) {
        return;
      }

      setSubmitError(null);
      setIsSavingLocal(true);
      try {
        const result = await mutations.update({
          id: payload.id,
          input: payload.input,
          beforeTeam: settledTeam,
          expectedScope: capturedScope,
        });
        if (!mountedRef.current || activeModalRef.current?.openSeq !== payload.openSeq) {
          return;
        }
        if (result.status === 'succeeded' || result.status === 'session_refresh_failed') {
          setModalTarget(null);
          setPartialCreatedTeam(null);
          setSubmitError(null);
          setSavedTeamName(result.data.name);
        } else if (result.status === 'error') {
          setSubmitError(result.error);
        }
      } finally {
        if (mountedRef.current) {
          setIsSavingLocal(false);
        }
      }
      return;
    }

    if (payload.kind === 'continue-members') {
      if (partialCreatedTeamRef.current?.id !== payload.createdTeam.id) {
        return;
      }
      setSubmitError(null);
      setIsSavingLocal(true);
      try {
        const result = await mutations.update({
          id: payload.createdTeam.id,
          input: payload.input,
          beforeTeam: payload.createdTeam,
          expectedScope: capturedScope,
        });
        if (!mountedRef.current || activeModalRef.current?.openSeq !== payload.openSeq) {
          return;
        }
        if (result.status === 'succeeded' || result.status === 'session_refresh_failed') {
          setModalTarget(null);
          setPartialCreatedTeam(null);
          setSubmitError(null);
          setSavedTeamName(result.data.name);
        } else if (result.status === 'error') {
          setSubmitError(result.error);
        }
      } finally {
        if (mountedRef.current) {
          setIsSavingLocal(false);
        }
      }
      return;
    }

    setSubmitError(null);
    setIsSavingLocal(true);
    try {
      const result = await mutations.create({
        input: payload.input,
        memberIds: payload.memberIds,
        expectedScope: capturedScope,
      });
      if (!mountedRef.current || activeModalRef.current?.openSeq !== payload.openSeq) {
        return;
      }
      if (result.status === 'succeeded') {
        if (result.data.kind === 'created_without_members') {
          setPartialCreatedTeam(result.data.team);
          setSubmitError(result.data.error);
          return;
        }
        setModalTarget(null);
        setPartialCreatedTeam(null);
        setSubmitError(null);
        setSavedTeamName(result.data.team.name);
      } else if (result.status === 'session_refresh_failed') {
        setModalTarget(null);
        setPartialCreatedTeam(null);
        setSubmitError(null);
        setSavedTeamName(result.data.team.name);
      } else if (result.status === 'error') {
        setSubmitError(result.error);
      }
    } finally {
      if (mountedRef.current) {
        setIsSavingLocal(false);
      }
    }
  };

  const handleRetrySessionRefresh = async () => {
    const capturedScope = scopeGenAtRender;
    setIsRetryingSession(true);
    try {
      await mutations.retrySessionRefresh(capturedScope);
    } finally {
      if (mountedRef.current) {
        setIsRetryingSession(false);
      }
    }
  };

  const showSessionRefreshFailed = syncState.phase === 'session_refresh_failed';
  const showPostSaveReloadError =
    !showSessionRefreshFailed && awaitingFreshList && teamsQuery.isError;
  const hideListForSessionSync =
    syncState.phase === 'refreshing_session' ||
    syncState.phase === 'session_refresh_failed' ||
    (syncState.phase === 'writing' && modalTarget === null);

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <Stack gap={4} style={{ minWidth: 0 }}>
          <Title order={1}>{t('teams:teams.title')}</Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('teams:teams.subtitle')}
          </Text>
        </Stack>

        <Group gap="xs" wrap="wrap" align="center">
          <ListPreferences
            state={prefs}
            options={columnOptions}
            filters={ALLOWED_FILTERS}
            onReset={() => {}}
          />
          {canManageTeams ? (
            <Button
              type="button"
              className="vpm-touch-control"
              disabled={actionsLocked || stations.length === 0}
              leftSection={<IconPlus size={16} aria-hidden="true" />}
              onClick={openCreate}
            >
              {t('teams:teams.actions.create')}
            </Button>
          ) : null}
        </Group>
      </Group>

      {showSessionRefreshFailed ? (
        <AdminAlert
          variant="warning"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              loading={isRetryingSession}
              disabled={isRetryingSession}
              onClick={() => void handleRetrySessionRefresh()}
            >
              {t('teams:teams.actions.retrySession')}
            </Button>
          }
        >
          {savedTeamName
            ? t('teams:teams.notices.savedSessionFailed', { name: savedTeamName })
            : t('teams:teams.notices.savedSessionFailedGeneric')}
        </AdminAlert>
      ) : showPostSaveReloadError ? (
        <AdminAlert
          variant="warning"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={() => void teamsQuery.refetch()}
            >
              {t('teams:teams.actions.retryReload')}
            </Button>
          }
        >
          {savedTeamName
            ? t('teams:teams.notices.savedReloadFailed', { name: savedTeamName })
            : t('teams:teams.notices.savedReloadFailedGeneric')}
        </AdminAlert>
      ) : savedTeamName !== null && !hideListForSessionSync ? (
        <AdminAlert
          variant="success"
          action={
            awaitingFreshList ? (
              !teamsQuery.isFetching ? (
                <Button
                  type="button"
                  variant="default"
                  className="vpm-touch-control"
                  onClick={() => void teamsQuery.refetch()}
                >
                  {t('teams:teams.actions.retryReload')}
                </Button>
              ) : undefined
            ) : (
              <ActionIcon
                type="button"
                variant="subtle"
                color="gray"
                className="vpm-touch-control"
                aria-label={t('common:close')}
                onClick={() => setSavedTeamName(null)}
              >
                <IconX size={16} aria-hidden="true" />
              </ActionIcon>
            )
          }
        >
          {t('teams:teams.notices.saved', { name: savedTeamName })}
        </AdminAlert>
      ) : null}

      <Card
        style={{
          backgroundColor: tokens.colors.surface,
          borderColor: tokens.colors.border,
        }}
      >
        <Group justify="space-between" align="flex-end" wrap="wrap" gap="sm">
          <Select
            label={t('teams:teams.filters.stationLabel')}
            data={stationFilterOptions}
            value={
              selectedStationId !== null ? String(selectedStationId) : ALL_STATIONS_FILTER_VALUE
            }
            allowDeselect={false}
            searchable={stationFilterOptions.length > 8}
            disabled={stationsQuery.isPending}
            style={{ flex: '1 1 260px', minWidth: 0 }}
            rightSection={
              selectedStationId !== null ? (
                <ActionIcon
                  type="button"
                  variant="subtle"
                  color="gray"
                  className="vpm-touch-control"
                  aria-label={t('teams:teams.filters.clearStation')}
                  onClick={() => setSelectedStationId(null)}
                >
                  <IconX size={16} aria-hidden="true" />
                </ActionIcon>
              ) : undefined
            }
            rightSectionPointerEvents={selectedStationId !== null ? 'all' : 'none'}
            rightSectionWidth={tokens.spacing['touch-target']}
            classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
            styles={{
              input: {
                fontSize: tokens.typography['body-lg'].fontSize,
              },
            }}
            onChange={(val) => {
              if (val === null || val === ALL_STATIONS_FILTER_VALUE) {
                setSelectedStationId(null);
                return;
              }
              const parsed = Number(val);
              if (Number.isSafeInteger(parsed) && parsed >= 1) {
                setSelectedStationId(parsed);
              }
            }}
          />

          {teamsQuery.isSuccess && !hideListForSessionSync ? (
            <Text size="sm" c={tokens.colors.muted} data-testid="teams-total">
              {t('teams:teams.summaryCount', { count: teams.length })}
            </Text>
          ) : null}
        </Group>
      </Card>

      {showSessionRefreshFailed ? null : (
        <ListStates
          isLoading={hideListForSessionSync || teamsQuery.isPending}
          error={!hideListForSessionSync && teamsQuery.isError ? teamsQuery.error : null}
          onRetry={() => void teamsQuery.refetch()}
          isEmpty={teams.length === 0}
          emptyMessage={
            selectedStationId !== null
              ? t('teams:teams.empty.noTeamsForStation')
              : t('teams:teams.empty.noTeams')
          }
          hasFilters={selectedStationId !== null}
          onClearFilters={() => setSelectedStationId(null)}
          keepStaleData={false}
          loadingRows={5}
        >
          <ResponsiveRecords
            records={teams}
            getKey={(team) => team.id}
            getTestId={(team) => `team-row-${team.id}`}
            columns={columns}
            actions={rowActions}
            actionsHeader={t('teams:teams.columns.actions')}
          />
        </ListStates>
      )}

      <TeamFormModal
        opened={modalTarget !== null}
        target={modalTarget}
        stations={stations}
        canManageTeams={canManageTeams}
        sessionReady={sessionReady}
        userId={userId}
        isSubmitting={isSavingLocal}
        syncPhase={syncState.phase}
        submitError={submitError}
        partialCreatedTeam={partialCreatedTeam}
        editTeamSettled={editTeamSettled}
        onClose={closeModal}
        onStationChanged={() => setSubmitError(null)}
        onSubmit={handleModalSubmit}
      />
    </Stack>
  );
}
