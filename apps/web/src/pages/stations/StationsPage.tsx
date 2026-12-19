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
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import { useListStations } from '../../queries/org';
import { useStationMutations } from '../../queries/stations';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import {
  buildStationTree,
  collectBranchStationIds,
  filterStationTree,
  type StationTreeNode,
} from './station-tree';
import {
  StationFormModal,
  type StationFormSubmitPayload,
  type StationModalTarget,
} from './StationFormModal';

type SavedNotice =
  | { kind: 'saved'; stationName: string }
  | { kind: 'session_refresh_failed'; stationName: string; error: unknown };

interface StationNodeViewProps {
  node: StationTreeNode;
  collapsedIds: ReadonlySet<number>;
  onToggleCollapse: (stationId: number) => void;
  onAddChild: (node: StationTreeNode) => void;
  onEdit: (node: StationTreeNode) => void;
}

function StationNodeView({
  node,
  collapsedIds,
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

  return (
    <Box
      role="treeitem"
      aria-expanded={hasChildren ? isExpanded : undefined}
      aria-level={depth + 1}
      data-testid="station-tree-node"
      data-station-id={station.id}
      data-station-depth={depth}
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
        }}
      >
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
          <Group
            align="flex-start"
            wrap="nowrap"
            gap="xs"
            style={{ flex: '1 1 200px', minWidth: 0 }}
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
              <Group gap="xs" wrap="wrap" align="center">
                <Text
                  fw={tokens.typography['title-md'].fontWeight}
                  size="sm"
                  style={{ overflowWrap: 'anywhere' }}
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
                      },
                    }}
                  >
                    {t('stations.scopeRootBadge')}
                  </Badge>
                ) : null}
              </Group>

              {locationText.length > 0 ? (
                <Text size="xs" c={tokens.colors.muted} style={{ overflowWrap: 'anywhere' }}>
                  {locationText}
                </Text>
              ) : null}
            </Stack>
          </Group>

          <Group gap="xs" wrap="wrap" style={{ flexShrink: 0 }}>
            <Button
              type="button"
              variant="default"
              size="sm"
              className="vpm-touch-control"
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
          role="group"
          ml={{ base: 12, sm: 24 }}
          pl={{ base: 'xs', sm: 'sm' }}
          style={{ borderLeft: `2px solid ${tokens.colors.border}` }}
        >
          {children.map((child) => (
            <StationNodeView
              key={child.station.id}
              node={child}
              collapsedIds={collapsedIds}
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
  const { t } = useTranslation(['teams', 'common', 'errors']);
  const { me, status, isLoggingOut, isRevalidating, can } = useSession();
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

  const stationsQuery = useListStations(sessionReady);
  const mutations = useStationMutations();

  const [search, setSearch] = useState('');
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<number>>(() => new Set());
  const [modalTarget, setModalTarget] = useState<StationModalTarget | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [notice, setNotice] = useState<SavedNotice | null>(null);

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
    if (!canCreateRoot) {
      return;
    }
    setSubmitError(null);
    setModalTarget({ kind: 'create-root' });
  };

  const openCreateChild = (node: StationTreeNode) => {
    setSubmitError(null);
    setModalTarget({ kind: 'create-child', parent: node.station });
  };

  const openEdit = (node: StationTreeNode) => {
    setSubmitError(null);
    setModalTarget({ kind: 'edit', station: node.station });
  };

  const closeModal = () => {
    setModalTarget(null);
    setSubmitError(null);
  };

  const handleSubmit = async (payload: StationFormSubmitPayload) => {
    setSubmitError(null);
    const result =
      payload.kind === 'create'
        ? await mutations.create(payload.input)
        : await mutations.update(payload.id, payload.input);

    if (!mountedRef.current) {
      return;
    }

    if (result.status === 'succeeded') {
      setModalTarget(null);
      setSubmitError(null);
      setNotice({ kind: 'saved', stationName: result.station.name });
      return;
    }

    if (result.status === 'session_refresh_failed') {
      setModalTarget(null);
      setSubmitError(null);
      setNotice({
        kind: 'session_refresh_failed',
        stationName: result.station.name,
        error: result.error,
      });
      return;
    }

    if (result.status === 'error') {
      setSubmitError(result.error);
    }
  };

  const handleRetrySessionRefresh = async () => {
    const result = await mutations.retrySessionRefresh();
    if (!mountedRef.current) {
      return;
    }
    if (result.status === 'succeeded' && notice) {
      setNotice({ kind: 'saved', stationName: notice.stationName });
    } else if (result.status === 'session_refresh_failed' && notice) {
      setNotice({
        kind: 'session_refresh_failed',
        stationName: notice.stationName,
        error: result.error,
      });
    }
  };

  const warningToken = tokens.components['alert-warning'];
  const successToken = tokens.components['alert-success'];
  const showPostSaveReloadError = notice?.kind === 'saved' && stationsQuery.isError;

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
            leftSection={<IconPlus size={16} aria-hidden="true" />}
            onClick={openCreateRoot}
          >
            {t('teams:stations.actions.addRoot')}
          </Button>
        ) : null}
      </Group>

      {notice?.kind === 'session_refresh_failed' ? (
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
                {t('teams:stations.notices.savedSessionFailed', { name: notice.stationName })}
              </Text>
              <Text size="xs" style={{ color: warningToken.textColor }}>
                {translateApiError(t, notice.error)}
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
                {t('teams:stations.notices.savedReloadFailed', { name: notice.stationName })}
              </Text>
              <Text size="xs" style={{ color: warningToken.textColor }}>
                {translateApiError(t, stationsQuery.error)}
              </Text>
            </Stack>
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={() => {
                void stationsQuery.refetch();
              }}
            >
              {t('teams:stations.actions.retryReload')}
            </Button>
          </Group>
        </Alert>
      ) : notice?.kind === 'saved' ? (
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
              {t('teams:stations.notices.saved', { name: notice.stationName })}
            </Text>
            <ActionIcon
              type="button"
              variant="subtle"
              color="gray"
              className="vpm-touch-control"
              aria-label={t('common:close')}
              onClick={() => setNotice(null)}
            >
              <IconX size={16} aria-hidden="true" />
            </ActionIcon>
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
            {stationsQuery.isSuccess ? (
              <Text size="sm" c={tokens.colors.muted} data-testid="stations-total">
                {t('teams:stations.summaryCount', { count: stations.length })}
              </Text>
            ) : null}

            {branchIds.length > 0 ? (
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

      {stationsQuery.isPending ? (
        <LoadingState rows={6} />
      ) : stationsQuery.isError && !showPostSaveReloadError ? (
        <ErrorState
          error={stationsQuery.error}
          onRetry={() => {
            void stationsQuery.refetch();
          }}
        />
      ) : stations.length === 0 ? (
        <EmptyState message={t('teams:stations.empty.noStations')} />
      ) : visibleTree.length === 0 ? (
        <EmptyState
          message={t('teams:stations.empty.noSearchMatches')}
          onClear={() => setSearch('')}
        />
      ) : (
        <Box role="tree" aria-label={t('teams:stations.treeAriaLabel')}>
          {visibleTree.map((node) => (
            <StationNodeView
              key={node.station.id}
              node={node}
              collapsedIds={collapsedIds}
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
        submitError={submitError}
        onClose={closeModal}
        onSubmit={handleSubmit}
      />
    </Stack>
  );
}
