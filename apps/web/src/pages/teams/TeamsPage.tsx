import { ActionIcon, Badge, Button, Card, Group, Select, Stack, Text, Title } from '@mantine/core';
import { IconPencil, IconPlus, IconX } from '@tabler/icons-react';
import { hashKey, useQueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import type { StationDto, TeamCandidateDto, TeamDto } from '@vpm/shared';
import {
  useCallback,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslation } from 'react-i18next';
import { isStaleVersionError } from '../../api/stale-version';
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
import { readSettledQuery } from '../../queries/settled-query';
import { teamsKeys, useListTeams, useTeamMutations } from '../../queries/teams';
import { useSession } from '../../session/useSession';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { useLatestRecord } from '../users/useLatestRecord';
import {
  ALL_STATIONS_FILTER_VALUE,
  formatTeamDateTime,
  MAX_TEAM_MEMBERS,
  readSettledTeamForEdit,
  TEAM_COLUMNS,
  type TeamColumn,
} from './team-helpers';
import { TeamFormModal, type TeamFormSubmitPayload, type TeamModalTarget } from './TeamFormModal';

const ALLOWED_FILTERS = {} as const;
const EMPTY_STATION_SET: ReadonlySet<number> = new Set();

const WRAPPABLE_NOTICE_STYLE = {
  display: 'inline-block',
  maxWidth: '100%',
  overflowWrap: 'anywhere' as const,
  wordBreak: 'break-word' as const,
};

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
    syncState.phase === 'refreshing_session' || syncState.phase === 'session_refresh_failed';

  const [selectedStationId, setSelectedStationId] = useState<number | null>(null);
  const [modalTarget, setModalTarget] = useState<TeamModalTarget | null>(null);
  const [partialCreatedTeam, setPartialCreatedTeam] = useState<TeamDto | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [conflictSeq, setConflictSeq] = useState<number | null>(null);
  const [savedTeamName, setSavedTeamName] = useState<string | null>(null);
  const [isSavingLocal, setIsSavingLocal] = useState(false);
  const [isRetryingSession, setIsRetryingSession] = useState(false);
  const [deniedTeamsError, setDeniedTeamsError] = useState<{
    userId: number | null;
    keyHash: string;
    error: ApiRequestError;
  } | null>(null);
  const [deniedCandidateState, setDeniedCandidateState] = useState<{
    userId: number | null;
    stations: ReadonlySet<number>;
  }>(() => ({ userId: null, stations: EMPTY_STATION_SET }));

  const deniedCandidateStations =
    deniedCandidateState.userId === userId ? deniedCandidateState.stations : EMPTY_STATION_SET;

  const openSeqRef = useRef(0);
  const activeModalRef = useRef<TeamModalTarget | null>(null);
  const partialCreatedTeamRef = useRef<TeamDto | null>(null);
  const conflictSeqRef = useRef<number | null>(null);
  const selectedStationIdRef = useRef<number | null>(null);
  const activeStationSelectionRef = useRef<{
    openSeq: number;
    stationId: number | null;
    stationSelectionSeq: number;
  }>({ openSeq: 0, stationId: null, stationSelectionSeq: 0 });
  const deniedCandidateStationsRef = useRef<ReadonlySet<number>>(deniedCandidateStations);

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
  const teamsQueryKeyHash = useMemo(() => hashKey(teamsQueryKey), [teamsQueryKey]);
  const isTeamsDenied =
    deniedTeamsError !== null &&
    deniedTeamsError.userId === userId &&
    deniedTeamsError.keyHash === teamsQueryKeyHash;

  const teamsQuery = useListTeams(
    teamsFilterQuery,
    sessionReady && !blockingSessionSync && !isTeamsDenied,
  );

  const stations = useMemo<readonly StationDto[]>(
    () => stationsQuery.data ?? [],
    [stationsQuery.data],
  );
  const stationsRef = useRef<readonly StationDto[]>(stations);
  const teamsQueryKeyRef = useRef<readonly unknown[]>(teamsQueryKey);

  useInsertionEffect(() => {
    activeModalRef.current = modalTarget;
    partialCreatedTeamRef.current = partialCreatedTeam;
    conflictSeqRef.current = conflictSeq;
    selectedStationIdRef.current = selectedStationId;
    deniedCandidateStationsRef.current = deniedCandidateStations;
    stationsRef.current = stations;
    teamsQueryKeyRef.current = teamsQueryKey;
  }, [
    modalTarget,
    partialCreatedTeam,
    conflictSeq,
    selectedStationId,
    deniedCandidateStations,
    stations,
    teamsQueryKey,
  ]);

  // Subscribe to QueryCache errors so 403/404 evicts cached rows and closes any open edit modal immediately.
  useEffect(() => {
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type !== 'updated' ||
        event.action.type !== 'error' ||
        event.query.queryHash !== teamsQueryKeyHash
      ) {
        return;
      }
      const err: unknown = event.action.error;
      if (err instanceof ApiRequestError && (err.status === 403 || err.status === 404)) {
        setDeniedTeamsError({ userId, keyHash: teamsQueryKeyHash, error: err });
        void queryClient.cancelQueries({ queryKey: teamsQueryKey, exact: true });
        queryClient.removeQueries({ queryKey: teamsQueryKey, exact: true });
        const active = activeModalRef.current;
        const isContinueMembersConflict =
          active !== null &&
          partialCreatedTeamRef.current !== null &&
          conflictSeqRef.current === active.openSeq;
        if (active?.kind === 'edit' || isContinueMembersConflict) {
          openSeqRef.current += 1;
          conflictSeqRef.current = null;
          partialCreatedTeamRef.current = null;
          setModalTarget(null);
          setPartialCreatedTeam(null);
          setSubmitError(null);
          setConflictSeq(null);
        }
      }
    });
  }, [queryClient, teamsQueryKey, teamsQueryKeyHash, userId]);

  // Subscribe directly to QueryCache metadata for this key so invalidateQueries({ refetchType: 'none' })
  // triggers immediate re-evaluation even when staleTime === 0.
  const trackedTeamListKey =
    modalTarget?.kind === 'edit' ? modalTarget.listQueryKey : teamsQueryKey;
  const trackedTeamListHash = useMemo(() => hashKey(trackedTeamListKey), [trackedTeamListKey]);
  const teamsCacheSnapshot = useSyncExternalStore(
    (onStoreChange) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (
          event.query.queryHash === trackedTeamListHash &&
          (event.type === 'updated' || event.type === 'removed')
        ) {
          onStoreChange();
        }
      }),
    () => {
      const st = queryClient.getQueryState(trackedTeamListKey);
      return `${st?.status ?? ''}:${st?.fetchStatus ?? ''}:${String(st?.isInvalidated ?? false)}:${st?.dataUpdatedAt ?? 0}`;
    },
  );
  const teamsQueryState = userId !== null ? queryClient.getQueryState(teamsQueryKey) : undefined;
  const isListFreshAfterWrite =
    syncState.phase === 'awaiting_reload' &&
    !isTeamsDenied &&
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
    syncState.phase === 'writing' ||
    blockingSessionSync ||
    awaitingFreshList ||
    isTeamsDenied ||
    teamsQuery.isPending ||
    teamsQuery.isError;

  const teams = useMemo(
    () => (isTeamsDenied ? [] : (teamsQuery.data ?? [])),
    [isTeamsDenied, teamsQuery.data],
  );

  const stationsById = useMemo(
    () => new Map(stations.map((station) => [station.id, station])),
    [stations],
  );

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
        render: (team) => team.lead_full_name,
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
          <Badge component="span" variant="light" color={team.active ? 'teal' : 'gray'}>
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
  }, [t, stationsById, dash, visibleOptionalColumns]);

  const openCreate = () => {
    if (!canManageTeams || actionsLocked) {
      return;
    }
    openSeqRef.current += 1;
    const nextOpenSeq = openSeqRef.current;
    activeStationSelectionRef.current = {
      openSeq: nextOpenSeq,
      stationId: selectedStationId,
      stationSelectionSeq: 0,
    };
    setSubmitError(null);
    conflictSeqRef.current = null;
    setConflictSeq(null);
    partialCreatedTeamRef.current = null;
    setPartialCreatedTeam(null);
    setModalTarget({
      kind: 'create',
      initialStationId: selectedStationId,
      openSeq: nextOpenSeq,
    });
  };

  const openEdit = (team: TeamDto) => {
    if (!canManageTeams || actionsLocked) {
      return;
    }
    openSeqRef.current += 1;
    setSubmitError(null);
    conflictSeqRef.current = null;
    setConflictSeq(null);
    partialCreatedTeamRef.current = null;
    setPartialCreatedTeam(null);
    setModalTarget({
      kind: 'edit',
      teamId: team.id,
      openSeq: openSeqRef.current,
      listQueryKey: teamsQueryKey,
    });
  };

  const closeModal = () => {
    if (isSavingLocal) {
      return;
    }
    openSeqRef.current += 1;
    conflictSeqRef.current = null;
    partialCreatedTeamRef.current = null;
    setModalTarget(null);
    setPartialCreatedTeam(null);
    setSubmitError(null);
    setConflictSeq(null);
  };

  const handleLatestLoaded = useCallback((record: TeamDto) => {
    if (activeModalRef.current === null) {
      return;
    }
    conflictSeqRef.current = null;
    setConflictSeq(null);
    setSubmitError(null);
    if (partialCreatedTeamRef.current !== null) {
      partialCreatedTeamRef.current = record;
      setPartialCreatedTeam(record);
    }
  }, []);

  const handleCandidatesDenied = useCallback(
    (stationId: number) => {
      setDeniedCandidateState((prev) => {
        const base = prev.userId === userId ? prev.stations : EMPTY_STATION_SET;
        if (base.has(stationId)) {
          return prev;
        }
        const next = new Set(base);
        next.add(stationId);
        return { userId, stations: next };
      });
    },
    [userId],
  );

  const handleCandidatesRetry = useCallback(
    (stationId: number) => {
      setDeniedCandidateState((prev) => {
        const base = prev.userId === userId ? prev.stations : EMPTY_STATION_SET;
        if (!base.has(stationId)) {
          return prev;
        }
        const next = new Set(base);
        next.delete(stationId);
        return { userId, stations: next };
      });
    },
    [userId],
  );

  const handleStationChanged = useCallback(
    (nextStationId: number | null, stationSelectionSeq: number) => {
      activeStationSelectionRef.current = {
        openSeq: activeModalRef.current?.openSeq ?? 0,
        stationId: nextStationId,
        stationSelectionSeq,
      };
      setSubmitError(null);
    },
    [],
  );

  const handleRetryTeamsList = useCallback(() => {
    if (deniedTeamsError?.userId === userId && deniedTeamsError.keyHash === teamsQueryKeyHash) {
      setDeniedTeamsError(null);
      return;
    }
    void teamsQuery.refetch();
  }, [deniedTeamsError, teamsQueryKeyHash, teamsQuery, userId]);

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

  // Compute settled team for edit or continue-members from live query cache (re-evaluates on invalidation too).
  const settledTeam = useMemo<TeamDto | undefined>(() => {
    void teamsCacheSnapshot;
    if (isTeamsDenied || teamsQuery.status !== 'success' || teamsQuery.isFetching) {
      return undefined;
    }
    if (partialCreatedTeam !== null) {
      return readSettledTeamForEdit(queryClient, teamsQueryKey, partialCreatedTeam.id);
    }
    if (modalTarget?.kind === 'edit') {
      return readSettledTeamForEdit(queryClient, modalTarget.listQueryKey, modalTarget.teamId);
    }
    return undefined;
  }, [
    teamsCacheSnapshot,
    isTeamsDenied,
    teamsQuery.status,
    teamsQuery.isFetching,
    partialCreatedTeam,
    modalTarget,
    queryClient,
    teamsQueryKey,
  ]);

  const conflictQueryKey =
    partialCreatedTeam !== null
      ? teamsQueryKey
      : modalTarget?.kind === 'edit'
        ? modalTarget.listQueryKey
        : teamsQueryKey;
  const conflictTargetId =
    partialCreatedTeam !== null
      ? partialCreatedTeam.id
      : modalTarget?.kind === 'edit'
        ? modalTarget.teamId
        : null;
  const latestTeam = useLatestRecord({
    queryKey: conflictQueryKey,
    query: teamsQuery,
    pick: (list) =>
      conflictTargetId === null ? undefined : list.find((item) => item.id === conflictTargetId),
  });
  const hasConflict = modalTarget !== null && conflictSeq === modalTarget.openSeq;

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
    if (conflictSeqRef.current === payload.openSeq) {
      return;
    }

    if (payload.kind === 'edit') {
      if (currentModal.kind !== 'edit' || currentModal.teamId !== payload.id) {
        return;
      }
      if (payload.input.member_ids.length > MAX_TEAM_MEMBERS) {
        return;
      }
      // Verify live settled team cache and settled in-scope candidates before writing.
      const liveSettled = readSettledTeamForEdit(
        queryClient,
        currentModal.listQueryKey,
        payload.id,
      );
      if (!liveSettled) {
        return;
      }
      const liveStationInScope = stationsRef.current.some((s) => s.id === payload.stationId);
      const liveCandidatesSettled =
        liveStationInScope &&
        !deniedCandidateStationsRef.current.has(payload.stationId) &&
        readSettledQuery<TeamCandidateDto[]>(
          queryClient,
          orgKeys.listCandidates(userId, { station_id: payload.stationId }),
        ) !== undefined;
      if (!liveCandidatesSettled) {
        return;
      }

      setSubmitError(null);
      setIsSavingLocal(true);
      try {
        const result = await mutations.update({
          id: payload.id,
          input: payload.input,
          beforeTeam: payload.beforeTeam,
          expectedScope: capturedScope,
        });
        if (!mountedRef.current || activeModalRef.current?.openSeq !== payload.openSeq) {
          return;
        }
        if (result.status === 'succeeded' || result.status === 'session_refresh_failed') {
          conflictSeqRef.current = null;
          partialCreatedTeamRef.current = null;
          setModalTarget(null);
          setPartialCreatedTeam(null);
          setSubmitError(null);
          setConflictSeq(null);
          setSavedTeamName(result.data.name);
        } else if (result.status === 'error') {
          if (isStaleVersionError(result.error)) {
            conflictSeqRef.current = payload.openSeq;
            void queryClient.invalidateQueries({
              queryKey: currentModal.listQueryKey,
              exact: true,
            });
            setConflictSeq(payload.openSeq);
          } else {
            setSubmitError(result.error);
          }
        }
      } finally {
        if (mountedRef.current) {
          setIsSavingLocal(false);
        }
      }
      return;
    }

    if (payload.kind === 'continue-members') {
      const activePartial = partialCreatedTeamRef.current;
      if (
        currentModal.kind !== 'create' ||
        activePartial === null ||
        activePartial.id !== payload.createdTeam.id
      ) {
        return;
      }
      if (payload.input.member_ids.length > MAX_TEAM_MEMBERS) {
        return;
      }
      // Enforce the same settled-team and settled-candidates guards as edit before PUT.
      const liveSettled = readSettledTeamForEdit(
        queryClient,
        teamsQueryKeyRef.current,
        activePartial.id,
      );
      if (!liveSettled) {
        return;
      }
      const liveStationInScope = stationsRef.current.some((s) => s.id === activePartial.station_id);
      const liveCandidatesSettled =
        liveStationInScope &&
        !deniedCandidateStationsRef.current.has(activePartial.station_id) &&
        readSettledQuery<TeamCandidateDto[]>(
          queryClient,
          orgKeys.listCandidates(userId, { station_id: activePartial.station_id }),
        ) !== undefined;
      if (!liveCandidatesSettled) {
        return;
      }

      setSubmitError(null);
      setIsSavingLocal(true);
      try {
        const result = await mutations.update({
          id: activePartial.id,
          input: payload.input,
          beforeTeam: activePartial,
          expectedScope: capturedScope,
        });
        if (!mountedRef.current || activeModalRef.current?.openSeq !== payload.openSeq) {
          return;
        }
        if (result.status === 'succeeded' || result.status === 'session_refresh_failed') {
          conflictSeqRef.current = null;
          partialCreatedTeamRef.current = null;
          setModalTarget(null);
          setPartialCreatedTeam(null);
          setSubmitError(null);
          setConflictSeq(null);
          setSavedTeamName(result.data.name);
        } else if (result.status === 'error') {
          if (isStaleVersionError(result.error)) {
            conflictSeqRef.current = payload.openSeq;
            void queryClient.invalidateQueries({
              queryKey: teamsQueryKeyRef.current,
              exact: true,
            });
            setConflictSeq(payload.openSeq);
          } else {
            setSubmitError(result.error);
          }
        }
      } finally {
        if (mountedRef.current) {
          setIsSavingLocal(false);
        }
      }
      return;
    }

    // payload.kind === 'create'
    if (currentModal.kind !== 'create' || partialCreatedTeamRef.current !== null) {
      return;
    }
    if (payload.memberIds.length > MAX_TEAM_MEMBERS) {
      return;
    }
    const activeSelection = activeStationSelectionRef.current;
    if (
      activeSelection.openSeq !== payload.openSeq ||
      activeSelection.stationSelectionSeq !== payload.stationSelectionSeq ||
      activeSelection.stationId !== payload.input.station_id
    ) {
      return;
    }
    const liveStationInScope = stationsRef.current.some((s) => s.id === payload.input.station_id);
    const liveCandidatesSettled =
      liveStationInScope &&
      !deniedCandidateStationsRef.current.has(payload.input.station_id) &&
      readSettledQuery<TeamCandidateDto[]>(
        queryClient,
        orgKeys.listCandidates(userId, { station_id: payload.input.station_id }),
      ) !== undefined;
    if (!liveCandidatesSettled) {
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
      if (result.status === 'succeeded' || result.status === 'session_refresh_failed') {
        if (result.data.kind === 'created_without_members') {
          partialCreatedTeamRef.current = result.data.team;
          setPartialCreatedTeam(result.data.team);
          if (
            selectedStationIdRef.current !== null &&
            selectedStationIdRef.current !== result.data.team.station_id
          ) {
            setSelectedStationId(null);
          }
          if (isStaleVersionError(result.data.error)) {
            conflictSeqRef.current = payload.openSeq;
            setConflictSeq(payload.openSeq);
          } else {
            setSubmitError(result.data.error);
          }
          return;
        }
        conflictSeqRef.current = null;
        partialCreatedTeamRef.current = null;
        setModalTarget(null);
        setPartialCreatedTeam(null);
        setSubmitError(null);
        setConflictSeq(null);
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
    !showSessionRefreshFailed && awaitingFreshList && (isTeamsDenied || teamsQuery.isError);
  const hideListForSessionSync =
    syncState.phase === 'refreshing_session' ||
    syncState.phase === 'session_refresh_failed' ||
    (syncState.phase === 'writing' && modalTarget === null);
  const listError = isTeamsDenied
    ? deniedTeamsError.error
    : teamsQuery.isError
      ? teamsQuery.error
      : null;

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
            onReset={() => setSelectedStationId(null)}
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
          <span style={WRAPPABLE_NOTICE_STYLE}>
            {savedTeamName
              ? t('teams:teams.notices.savedSessionFailed', { name: savedTeamName })
              : t('teams:teams.notices.savedSessionFailedGeneric')}
          </span>
        </AdminAlert>
      ) : showPostSaveReloadError ? (
        <AdminAlert
          variant="warning"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={handleRetryTeamsList}
            >
              {t('teams:teams.actions.retryReload')}
            </Button>
          }
        >
          <span style={WRAPPABLE_NOTICE_STYLE}>
            {savedTeamName
              ? t('teams:teams.notices.savedReloadFailed', { name: savedTeamName })
              : t('teams:teams.notices.savedReloadFailedGeneric')}
          </span>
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
                  onClick={handleRetryTeamsList}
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
          <span style={WRAPPABLE_NOTICE_STYLE}>
            {t('teams:teams.notices.saved', { name: savedTeamName })}
          </span>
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

          {!isTeamsDenied && teamsQuery.isSuccess && !hideListForSessionSync ? (
            <Text size="sm" c={tokens.colors.muted} data-testid="teams-total">
              {t('teams:teams.summaryCount', { count: teams.length })}
            </Text>
          ) : null}
        </Group>
      </Card>

      {showSessionRefreshFailed ? null : (
        <ListStates
          isLoading={hideListForSessionSync || (!isTeamsDenied && teamsQuery.isPending)}
          error={!hideListForSessionSync ? listError : null}
          onRetry={handleRetryTeamsList}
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
        isRetryingSession={isRetryingSession}
        syncPhase={syncState.phase}
        submitError={submitError}
        conflict={hasConflict ? latestTeam : null}
        partialCreatedTeam={partialCreatedTeam}
        settledTeam={settledTeam}
        isTeamsListFetching={teamsQuery.isFetching}
        deniedCandidateStations={deniedCandidateStations}
        onLatestLoaded={handleLatestLoaded}
        onClose={closeModal}
        onStationChanged={handleStationChanged}
        onCandidatesDenied={handleCandidatesDenied}
        onCandidatesRetry={handleCandidatesRetry}
        onRetryTeamsList={handleRetryTeamsList}
        onRetrySessionRefresh={() => void handleRetrySessionRefresh()}
        onSubmit={handleModalSubmit}
      />
    </Stack>
  );
}
