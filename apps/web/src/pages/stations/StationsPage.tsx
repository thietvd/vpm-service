import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Group,
  Paper,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import {
  IconAlertCircle,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconEdit,
  IconPlus,
  IconSearch,
  IconX,
} from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import type { StationDto } from '@vpm/shared';
import { useCallback, useEffect, useInsertionEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isStaleVersionError } from '../../api/stale-version';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import { listStationsPrefix, orgKeys, useListStations } from '../../queries/org';
import { useStationMutations } from '../../queries/stations';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { useLatestRecord, type LatestRecord } from '../users/useLatestRecord';
import {
  buildStationTree,
  collectBranchStationIds,
  filterStationTree,
  isUsableStation,
  type StationTreeNode,
} from './station-tree';
import {
  StationFormModal,
  type StationFormSubmitPayload,
  type StationModalTarget,
} from './StationFormModal';

type PickedUsableStation = { usable: true; record: StationDto } | { usable: false };

function pickStationById(
  list: readonly StationDto[],
  targetId: number | null,
): PickedUsableStation | undefined {
  if (targetId === null) {
    return undefined;
  }
  const found = list.find((item) => item.id === targetId);
  if (!found) {
    return undefined;
  }
  return isUsableStation(found) ? { usable: true, record: found } : { usable: false };
}

const MOBILE_MAX_INDENT_DEPTH = 3;
const DESKTOP_MAX_INDENT_DEPTH = 6;

interface StationNodeViewProps {
  node: StationTreeNode;
  collapsedIds: ReadonlySet<number>;
  actionsLocked: boolean;
  onToggleCollapse: (stationId: number) => void;
  onAddChild: (node: StationTreeNode) => void;
  onEdit: (node: StationTreeNode) => void;
}

function StationNodeView({
  node,
  collapsedIds,
  actionsLocked,
  onToggleCollapse,
  onAddChild,
  onEdit,
}: StationNodeViewProps) {
  const { t } = useTranslation('teams');
  const { station, children, depth, isScopeRoot } = node;
  const hasChildren = children.length > 0;
  const isExpanded = !collapsedIds.has(station.id);

  const locationParts = [station.province, station.city].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0,
  );
  const locationText = locationParts.join(' · ');

  const typeBadgeToken =
    station.type === 'OPT'
      ? tokens.components['badge-status-new']
      : tokens.components['badge-status-assign'];
  const statusBadgeToken = station.active
    ? tokens.components['badge-status-success']
    : tokens.components['badge-status-discard'];

  const indentMobile = depth < MOBILE_MAX_INDENT_DEPTH;
  const indentDesktop = depth < DESKTOP_MAX_INDENT_DEPTH;

  return (
    <Box
      component="li"
      data-testid="station-tree-node"
      data-station-id={station.id}
      data-station-depth={depth}
      style={{ listStyle: 'none', minWidth: 0 }}
    >
      <Paper
        withBorder
        radius="lg"
        p="sm"
        mb="xs"
        style={{
          backgroundColor: tokens.colors.surface,
          borderColor: tokens.colors.border,
          minHeight: tokens.spacing['touch-target'],
          minWidth: 0,
        }}
      >
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
          <Group
            align="flex-start"
            wrap="nowrap"
            gap="xs"
            style={{ flex: '1 1 180px', minWidth: 0 }}
          >
            {hasChildren ? (
              <ActionIcon
                type="button"
                variant="subtle"
                color="gray"
                className="vpm-touch-control"
                aria-expanded={isExpanded}
                aria-label={
                  isExpanded
                    ? t('stations.actions.collapseBranch', { name: station.name })
                    : t('stations.actions.expandBranch', { name: station.name })
                }
                data-testid={`station-toggle-${station.id}`}
                onClick={() => onToggleCollapse(station.id)}
              >
                {isExpanded ? (
                  <IconChevronDown size={18} aria-hidden="true" />
                ) : (
                  <IconChevronRight size={18} aria-hidden="true" />
                )}
              </ActionIcon>
            ) : (
              <Box w={24} aria-hidden="true" style={{ flexShrink: 0 }} />
            )}

            <Stack gap={4} style={{ minWidth: 0, flex: 1 }}>
              <Group gap="xs" wrap="wrap" align="center" style={{ minWidth: 0 }}>
                <Text
                  fw={tokens.typography['title-md'].fontWeight}
                  size="sm"
                  style={{ overflowWrap: 'anywhere', wordBreak: 'break-word', minWidth: 0 }}
                >
                  {station.name}
                </Text>

                <Badge
                  size="sm"
                  radius="xl"
                  styles={{
                    root: {
                      backgroundColor: typeBadgeToken.backgroundColor,
                      color: typeBadgeToken.textColor,
                      textTransform: 'none',
                      maxWidth: '100%',
                    },
                  }}
                >
                  {t(`stations.types.${station.type}`)}
                </Badge>

                <Badge
                  size="sm"
                  radius="xl"
                  styles={{
                    root: {
                      backgroundColor: statusBadgeToken.backgroundColor,
                      color: statusBadgeToken.textColor,
                      textTransform: 'none',
                      maxWidth: '100%',
                    },
                  }}
                >
                  {station.active ? t('stations.status.active') : t('stations.status.inactive')}
                </Badge>

                {isScopeRoot ? (
                  <Badge
                    size="sm"
                    radius="xl"
                    styles={{
                      root: {
                        backgroundColor: tokens.components['alert-info'].backgroundColor,
                        color: tokens.components['alert-info'].textColor,
                        textTransform: 'none',
                        maxWidth: '100%',
                      },
                    }}
                  >
                    {t('stations.scopeRootBadge')}
                  </Badge>
                ) : null}
              </Group>

              {locationText.length > 0 ? (
                <Text
                  size="xs"
                  c={tokens.colors.muted}
                  style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
                >
                  {locationText}
                </Text>
              ) : null}
            </Stack>
          </Group>

          <Group gap="xs" wrap="wrap" style={{ minWidth: 0, maxWidth: '100%' }}>
            <Button
              type="button"
              variant="default"
              size="sm"
              className="vpm-touch-control"
              disabled={actionsLocked}
              leftSection={<IconPlus size={14} aria-hidden="true" />}
              aria-label={t('stations.actions.addChildOf', { name: station.name })}
              onClick={() => onAddChild(node)}
            >
              {t('stations.actions.addChild')}
            </Button>

            <Button
              type="button"
              variant="default"
              size="sm"
              className="vpm-touch-control"
              disabled={actionsLocked}
              leftSection={<IconEdit size={14} aria-hidden="true" />}
              aria-label={t('stations.actions.editStation', { name: station.name })}
              onClick={() => onEdit(node)}
            >
              {t('stations.actions.edit')}
            </Button>
          </Group>
        </Group>
      </Paper>

      {hasChildren && isExpanded ? (
        <Box
          component="ul"
          data-testid={`station-children-${station.id}`}
          ml={{ base: indentMobile ? 12 : 0, sm: indentDesktop ? 24 : 0 }}
          pl={{ base: indentMobile ? 'xs' : 0, sm: indentDesktop ? 'sm' : 0 }}
          style={{
            listStyle: 'none',
            marginTop: 0,
            marginBottom: 0,
            marginRight: 0,
            paddingTop: 0,
            paddingBottom: 0,
            paddingRight: 0,
            borderLeft:
              indentMobile || indentDesktop ? `2px solid ${tokens.colors.border}` : undefined,
          }}
        >
          {children.map((child) => (
            <StationNodeView
              key={child.station.id}
              node={child}
              collapsedIds={collapsedIds}
              actionsLocked={actionsLocked}
              onToggleCollapse={onToggleCollapse}
              onAddChild={onAddChild}
              onEdit={onEdit}
            />
          ))}
        </Box>
      ) : null}
    </Box>
  );
}

export function StationsPage() {
  const { t } = useTranslation(['teams', 'customers', 'common', 'errors']);
  const { me, status, isLoggingOut, isRevalidating, can, getScopeGeneration } = useSession();
  const queryClient = useQueryClient();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const sessionReady =
    status === 'authenticated' &&
    me !== null &&
    !me.must_change_password &&
    !isLoggingOut &&
    !isRevalidating &&
    can('station.manage');

  const canCreateRoot = me?.stations.all === true;
  const userId = me?.id ?? null;

  const mutations = useStationMutations();
  const { syncState, acknowledgeTreeReloaded } = mutations;

  const blockingSessionSync =
    syncState.phase === 'writing' ||
    syncState.phase === 'refreshing_session' ||
    syncState.phase === 'session_refresh_failed';

  const [isHandlingWrite, setIsHandlingWrite] = useState(false);
  const treeQueryEnabled = sessionReady && !blockingSessionSync && !isHandlingWrite;
  const stationsQuery = useListStations(treeQueryEnabled);

  const [search, setSearch] = useState('');
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<number>>(() => new Set());
  const [modalTarget, setModalTarget] = useState<StationModalTarget | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [conflictSeq, setConflictSeq] = useState<number | null>(null);
  const [savedStationName, setSavedStationName] = useState<string | null>(null);
  const [unusableEditError, setUnusableEditError] = useState(false);

  const openSeqRef = useRef(0);
  const activeModalRef = useRef<StationModalTarget | null>(null);
  const conflictSeqRef = useRef<number | null>(null);
  const handlingWriteRef = useRef(false);
  const wasFetchingStationsRef = useRef(false);

  useEffect(() => {
    if (
      wasFetchingStationsRef.current &&
      !stationsQuery.isFetching &&
      stationsQuery.status === 'success'
    ) {
      setUnusableEditError(false);
    }
    wasFetchingStationsRef.current = stationsQuery.isFetching;
  }, [stationsQuery.isFetching, stationsQuery.status]);

  useInsertionEffect(() => {
    activeModalRef.current = modalTarget;
    conflictSeqRef.current = conflictSeq;
  }, [modalTarget, conflictSeq]);

  const stationsQueryState =
    userId !== null ? queryClient.getQueryState(orgKeys.listStations(userId)) : undefined;
  const isTreeFreshAfterWrite =
    syncState.phase === 'awaiting_tree_reload' &&
    stationsQuery.status === 'success' &&
    !stationsQuery.isFetching &&
    stationsQueryState?.isInvalidated === false &&
    stationsQuery.dataUpdatedAt > syncState.writeCompletedAt;

  useEffect(() => {
    if (isTreeFreshAfterWrite) {
      acknowledgeTreeReloaded();
    }
  }, [isTreeFreshAfterWrite, acknowledgeTreeReloaded]);

  const awaitingFreshTree = syncState.phase === 'awaiting_tree_reload' && !isTreeFreshAfterWrite;
  const actionsLocked =
    mutations.isSaving ||
    blockingSessionSync ||
    awaitingFreshTree ||
    stationsQuery.isPending ||
    stationsQuery.isError;

  const stations = useMemo(() => stationsQuery.data ?? [], [stationsQuery.data]);
  const fullTree = useMemo(() => buildStationTree(stations), [stations]);
  const visibleTree = useMemo(() => filterStationTree(fullTree, search), [fullTree, search]);
  const branchIds = useMemo(() => collectBranchStationIds(fullTree), [fullTree]);

  const toggleCollapse = (stationId: number) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(stationId)) {
        next.delete(stationId);
      } else {
        next.add(stationId);
      }
      return next;
    });
  };

  const expandAll = () => {
    setCollapsedIds(new Set());
  };

  const collapseAll = () => {
    setCollapsedIds(new Set(branchIds));
  };

  const openCreateRoot = () => {
    if (!canCreateRoot || actionsLocked) {
      return;
    }
    setUnusableEditError(false);
    openSeqRef.current += 1;
    const next: StationModalTarget = { kind: 'create-root', openSeq: openSeqRef.current };
    activeModalRef.current = next;
    conflictSeqRef.current = null;
    setSubmitError(null);
    setConflictSeq(null);
    setModalTarget(next);
  };

  const openCreateChild = (node: StationTreeNode) => {
    if (actionsLocked) {
      return;
    }
    setUnusableEditError(false);
    openSeqRef.current += 1;
    const next: StationModalTarget = {
      kind: 'create-child',
      parent: node.station,
      openSeq: openSeqRef.current,
    };
    activeModalRef.current = next;
    conflictSeqRef.current = null;
    setSubmitError(null);
    setConflictSeq(null);
    setModalTarget(next);
  };

  const openEdit = (node: StationTreeNode) => {
    if (actionsLocked) {
      return;
    }
    if (!isUsableStation(node.station)) {
      setUnusableEditError(true);
      return;
    }
    setUnusableEditError(false);
    openSeqRef.current += 1;
    const next: StationModalTarget = {
      kind: 'edit',
      station: node.station,
      openSeq: openSeqRef.current,
    };
    activeModalRef.current = next;
    conflictSeqRef.current = null;
    setSubmitError(null);
    setConflictSeq(null);
    setModalTarget(next);
  };

  const closeModal = () => {
    openSeqRef.current += 1;
    activeModalRef.current = null;
    conflictSeqRef.current = null;
    setModalTarget(null);
    setSubmitError(null);
    setConflictSeq(null);
  };

  const handleLatestLoaded = useCallback((openSeq: number, record: StationDto) => {
    const active = activeModalRef.current;
    if (
      active === null ||
      active.kind !== 'edit' ||
      active.openSeq !== openSeq ||
      active.station.id !== record.id ||
      !isUsableStation(record)
    ) {
      return;
    }
    conflictSeqRef.current = null;
    setConflictSeq(null);
    setSubmitError(null);
  }, []);

  const activeOpenSeq = modalTarget?.openSeq ?? 0;
  const onModalLatestLoaded = useCallback(
    (record: StationDto) => {
      handleLatestLoaded(activeOpenSeq, record);
    },
    [handleLatestLoaded, activeOpenSeq],
  );

  const stationsQueryKey = useMemo(() => orgKeys.listStations(userId), [userId]);
  const editStationId = modalTarget?.kind === 'edit' ? modalTarget.station.id : null;
  const latestStationResult = useLatestRecord<StationDto[], PickedUsableStation>({
    queryKey: stationsQueryKey,
    query: stationsQuery,
    pick: (list) => pickStationById(list, editStationId),
  });
  const latestStation: LatestRecord<StationDto> & { reload: () => void } =
    latestStationResult.status !== 'ready'
      ? latestStationResult
      : latestStationResult.record.usable
        ? {
            status: 'ready',
            record: latestStationResult.record.record,
            reload: latestStationResult.reload,
          }
        : { status: 'failed', reload: latestStationResult.reload };
  const hasConflict =
    modalTarget !== null &&
    modalTarget.kind === 'edit' &&
    conflictSeq === modalTarget.openSeq &&
    syncState.phase === 'idle';

  const handleSubmit = async (payload: StationFormSubmitPayload) => {
    if (handlingWriteRef.current) {
      return;
    }
    const currentModal = activeModalRef.current;
    if (!currentModal || currentModal.openSeq !== payload.openSeq) {
      return;
    }
    if (conflictSeqRef.current === payload.openSeq) {
      return;
    }
    if (
      payload.kind === 'edit' &&
      (currentModal.kind !== 'edit' ||
        currentModal.station.id !== payload.id ||
        !Number.isSafeInteger(payload.input.base_version) ||
        payload.input.base_version < 1)
    ) {
      return;
    }

    const capturedScope = getScopeGeneration();
    handlingWriteRef.current = true;
    setSubmitError(null);
    setIsHandlingWrite(true);
    try {
      const result =
        payload.kind === 'create'
          ? await mutations.create(payload.input)
          : await mutations.update(payload.id, payload.input);

      if (!mountedRef.current) {
        return;
      }

      const isSameOpen = activeModalRef.current?.openSeq === payload.openSeq;

      if (result.status === 'succeeded' || result.status === 'session_refresh_failed') {
        setSavedStationName(result.station.name);
        if (isSameOpen) {
          openSeqRef.current += 1;
          activeModalRef.current = null;
          conflictSeqRef.current = null;
          setModalTarget(null);
          setSubmitError(null);
          setConflictSeq(null);
        }
        return;
      }

      if (!isSameOpen) {
        return;
      }

      if (result.status === 'error') {
        if (payload.kind === 'edit' && isStaleVersionError(result.error)) {
          conflictSeqRef.current = payload.openSeq;
          await queryClient.cancelQueries({ queryKey: listStationsPrefix() });
          if (!mountedRef.current || getScopeGeneration() !== capturedScope) {
            return;
          }
          void queryClient.invalidateQueries({ queryKey: listStationsPrefix() });
          if (activeModalRef.current?.openSeq === payload.openSeq) {
            setConflictSeq(payload.openSeq);
          }
        } else {
          setSubmitError(result.error);
        }
      }
    } finally {
      handlingWriteRef.current = false;
      if (mountedRef.current) {
        setIsHandlingWrite(false);
      }
    }
  };

  const handleRetrySessionRefresh = async () => {
    const result = await mutations.retrySessionRefresh();
    if (!mountedRef.current) {
      return;
    }
    if (result.status === 'succeeded' && syncState.phase === 'session_refresh_failed') {
      setSavedStationName(syncState.station.name);
    }
  };

  const warningToken = tokens.components['alert-warning'];
  const successToken = tokens.components['alert-success'];

  const activeSavedName =
    syncState.phase === 'awaiting_tree_reload' ? syncState.station.name : savedStationName;
  const showSessionRefreshFailed = syncState.phase === 'session_refresh_failed';
  const showPostSaveReloadError =
    !showSessionRefreshFailed && activeSavedName !== null && stationsQuery.isError;
  const hideStaleTreeForSessionSync =
    syncState.phase === 'refreshing_session' ||
    syncState.phase === 'session_refresh_failed' ||
    (syncState.phase === 'writing' && modalTarget === null);
  const hideTreeOnError = stationsQuery.isError && (!awaitingFreshTree || stations.length === 0);
  const retryTreeReload = () => {
    void stationsQuery.refetch();
  };
  const handleReloadUnusable = async () => {
    const res = await stationsQuery.refetch();
    if (mountedRef.current && !res.isError) {
      setUnusableEditError(false);
    }
  };

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <Stack gap={4} style={{ minWidth: 0 }}>
          <Title order={1}>{t('teams:stations.title')}</Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('teams:stations.subtitle')}
          </Text>
        </Stack>

        {canCreateRoot ? (
          <Button
            type="button"
            className="vpm-touch-control"
            disabled={actionsLocked}
            leftSection={<IconPlus size={16} aria-hidden="true" />}
            onClick={openCreateRoot}
          >
            {t('teams:stations.actions.addRoot')}
          </Button>
        ) : null}
      </Group>

      {showSessionRefreshFailed ? (
        <Alert
          role="alert"
          radius="md"
          icon={<IconAlertCircle size={18} stroke={2} aria-hidden="true" />}
          styles={{
            root: {
              backgroundColor: warningToken.backgroundColor,
              color: warningToken.textColor,
              borderRadius: warningToken.rounded,
              padding: warningToken.padding,
            },
            message: { color: warningToken.textColor },
            icon: { color: warningToken.textColor },
          }}
        >
          <Group justify="space-between" align="center" wrap="wrap" gap="sm">
            <Stack gap={2} style={{ minWidth: 0, flex: 1 }}>
              <Text size="sm" fw={600} style={{ color: warningToken.textColor }}>
                {t('teams:stations.notices.savedSessionFailed', { name: syncState.station.name })}
              </Text>
              <Text size="xs" style={{ color: warningToken.textColor }}>
                {translateApiError(t, syncState.error)}
              </Text>
            </Stack>
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              loading={mutations.isRetryingSession}
              disabled={mutations.isRetryingSession}
              onClick={() => {
                void handleRetrySessionRefresh();
              }}
            >
              {t('teams:stations.actions.retrySession')}
            </Button>
          </Group>
        </Alert>
      ) : showPostSaveReloadError ? (
        <Alert
          role="status"
          radius="md"
          icon={<IconAlertCircle size={18} stroke={2} aria-hidden="true" />}
          styles={{
            root: {
              backgroundColor: warningToken.backgroundColor,
              color: warningToken.textColor,
              borderRadius: warningToken.rounded,
              padding: warningToken.padding,
            },
            message: { color: warningToken.textColor },
            icon: { color: warningToken.textColor },
          }}
        >
          <Text size="sm" fw={600} style={{ color: warningToken.textColor }}>
            {t('teams:stations.notices.savedReloadFailed', { name: activeSavedName })}
          </Text>
        </Alert>
      ) : activeSavedName !== null && !hideStaleTreeForSessionSync ? (
        <Alert
          role="status"
          radius="md"
          icon={<IconCheck size={18} stroke={2} aria-hidden="true" />}
          styles={{
            root: {
              backgroundColor: successToken.backgroundColor,
              color: successToken.textColor,
              borderRadius: successToken.rounded,
              padding: successToken.padding,
            },
            message: { color: successToken.textColor },
            icon: { color: successToken.textColor },
          }}
        >
          <Group justify="space-between" align="center" wrap="wrap" gap="sm">
            <Text size="sm" style={{ color: successToken.textColor }}>
              {t('teams:stations.notices.saved', { name: activeSavedName })}
            </Text>
            {awaitingFreshTree ? (
              !stationsQuery.isFetching && (
                <Button
                  type="button"
                  variant="default"
                  className="vpm-touch-control"
                  onClick={retryTreeReload}
                >
                  {t('teams:stations.actions.retryReload')}
                </Button>
              )
            ) : (
              <ActionIcon
                type="button"
                variant="subtle"
                color="gray"
                className="vpm-touch-control"
                aria-label={t('common:close')}
                onClick={() => setSavedStationName(null)}
              >
                <IconX size={16} aria-hidden="true" />
              </ActionIcon>
            )}
          </Group>
        </Alert>
      ) : null}

      <Card
        style={{
          backgroundColor: tokens.colors.surface,
          borderColor: tokens.colors.border,
        }}
      >
        <Group justify="space-between" align="flex-end" wrap="wrap" gap="sm">
          <TextInput
            label={t('teams:stations.filters.searchLabel')}
            placeholder={t('teams:stations.filters.searchPlaceholder')}
            value={search}
            style={{ flex: '1 1 240px', minWidth: 0 }}
            leftSection={<IconSearch size={16} aria-hidden="true" />}
            rightSection={
              search.length > 0 ? (
                <ActionIcon
                  type="button"
                  variant="subtle"
                  color="gray"
                  className="vpm-touch-control"
                  aria-label={t('teams:stations.filters.clearSearch')}
                  onClick={() => setSearch('')}
                >
                  <IconX size={16} aria-hidden="true" />
                </ActionIcon>
              ) : undefined
            }
            rightSectionPointerEvents={search.length > 0 ? 'all' : 'none'}
            rightSectionWidth={tokens.spacing['touch-target']}
            classNames={{ input: 'vpm-touch-input' }}
            styles={{
              input: {
                fontSize: tokens.typography['body-lg'].fontSize,
              },
            }}
            onChange={(e) => setSearch(e.currentTarget.value)}
          />

          <Group gap="xs" wrap="wrap" align="center">
            {stationsQuery.isSuccess && !hideStaleTreeForSessionSync ? (
              <Text size="sm" c={tokens.colors.muted} data-testid="stations-total">
                {t('teams:stations.summaryCount', { count: stations.length })}
              </Text>
            ) : null}

            {branchIds.length > 0 && !hideStaleTreeForSessionSync ? (
              <>
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  className="vpm-touch-control"
                  onClick={expandAll}
                >
                  {t('teams:stations.filters.expandAll')}
                </Button>
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  className="vpm-touch-control"
                  onClick={collapseAll}
                >
                  {t('teams:stations.filters.collapseAll')}
                </Button>
              </>
            ) : null}
          </Group>
        </Group>
      </Card>

      {stationsQuery.isError && !hideStaleTreeForSessionSync ? (
        <ErrorState error={stationsQuery.error} onRetry={retryTreeReload} />
      ) : null}

      {unusableEditError && !hideStaleTreeForSessionSync && !stationsQuery.isError ? (
        <AdminAlert
          variant="warning"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              disabled={stationsQuery.isFetching}
              onClick={() => {
                void handleReloadUnusable();
              }}
            >
              {t('customers:sync.reload')}
            </Button>
          }
        >
          {t('customers:sync.latestFailed')}
        </AdminAlert>
      ) : null}

      {showSessionRefreshFailed ? null : hideStaleTreeForSessionSync || stationsQuery.isPending ? (
        <LoadingState rows={6} />
      ) : hideTreeOnError ? null : stations.length === 0 ? (
        <EmptyState message={t('teams:stations.empty.noStations')} />
      ) : visibleTree.length === 0 ? (
        <EmptyState
          message={t('teams:stations.empty.noSearchMatches')}
          onClear={() => setSearch('')}
        />
      ) : (
        <Box
          component="ul"
          aria-label={t('teams:stations.treeAriaLabel')}
          style={{ listStyle: 'none', margin: 0, padding: 0 }}
        >
          {visibleTree.map((node) => (
            <StationNodeView
              key={node.station.id}
              node={node}
              collapsedIds={collapsedIds}
              actionsLocked={actionsLocked}
              onToggleCollapse={toggleCollapse}
              onAddChild={openCreateChild}
              onEdit={openEdit}
            />
          ))}
        </Box>
      )}

      <StationFormModal
        opened={modalTarget !== null}
        target={modalTarget}
        stations={stations}
        canSelectRoot={canCreateRoot}
        isSubmitting={mutations.isSaving}
        writeLocked={isHandlingWrite}
        submitError={submitError}
        conflict={hasConflict ? latestStation : null}
        onLatestLoaded={onModalLatestLoaded}
        onClose={closeModal}
        onSubmit={handleSubmit}
      />
    </Stack>
  );
}
