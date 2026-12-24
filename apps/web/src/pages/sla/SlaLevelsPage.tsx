import { Badge, Button, Group, Stack, Text, Title } from '@mantine/core';
import { IconPencil, IconPlus } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import type { SlaCommitmentDto, SlaLevelDto } from '@vpm/shared';
import { useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
import { useListPreferences } from '../../queries/preferences';
import { readSettledQuery } from '../../queries/settled-query';
import { slaKeys, useListSlaLevels, useSlaLevelMutations } from '../../queries/sla';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { useDeniedQuery } from '../users/useDeniedQuery';
import { useSettledQuery } from '../users/useSettledQuery';
import { CustomerConfigPanel } from './CustomerConfigPanel';
import {
  LevelFormModal,
  type LevelFormSubmitPayload,
  type LevelModalTarget,
} from './LevelFormModal';
import {
  formatSlaDateTime,
  SLA_01_ALLOWED_FILTERS,
  SLA_LEVEL_COLUMNS,
  type SlaLevelColumn,
} from './sla-helpers';

type SavedNotice = { kind: 'created' } | { kind: 'updated'; name: string };

export function SlaLevelsPage() {
  const { t } = useTranslation(['sla', 'preferences', 'common', 'errors']);
  const queryClient = useQueryClient();
  const { ready: sessionReady, userId } = useSessionReady({ permission: 'sla.manage' });

  const mutations = useSlaLevelMutations();
  const { syncState, acknowledgeReload, scopeGenAtRender } = mutations;

  const [modal, setModal] = useState<LevelModalTarget | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [staleDetectedSeq, setStaleDetectedSeq] = useState(0);
  const [savedNotice, setSavedNotice] = useState<SavedNotice | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  const openSeqRef = useRef(0);
  const activeModalRef = useRef<LevelModalTarget | null>(null);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const prefs = useListPreferences({
    screenCode: 'SLA-01',
    allowedColumns: SLA_LEVEL_COLUMNS,
    allowedFilters: SLA_01_ALLOWED_FILTERS,
    sourcesReady: true,
  });

  const listKey = slaKeys.listSlaLevels(userId);
  const listDenied = useDeniedQuery(listKey);
  const isListDenied = listDenied.deniedError !== null;
  const levelsQuery = useListSlaLevels(sessionReady && !isListDenied);
  const settledList = useSettledQuery<SlaLevelDto[]>(listKey);

  useInsertionEffect(() => {
    activeModalRef.current = modal;
  }, [modal]);

  // Đổi phạm vi hoặc nguồn danh sách bị từ chối thì đóng hộp và xóa thông báo đã lưu ngay.
  if (modal !== null && modal.scope !== scopeGenAtRender) {
    setModal(null);
    setSubmitError(null);
  } else if (modal !== null && isListDenied) {
    setModal(null);
    setSubmitError(null);
  }
  if (isListDenied && savedNotice !== null) {
    setSavedNotice(null);
  }

  const isListFreshAfterWrite =
    syncState.phase === 'awaiting_reload' &&
    !isListDenied &&
    levelsQuery.status === 'success' &&
    !levelsQuery.isFetching &&
    queryClient.getQueryState(listKey)?.isInvalidated === false &&
    levelsQuery.dataUpdatedAt > syncState.writeCompletedAt;

  // Chạy cả lúc mount sau khi rời màn rồi quay lại và khi GET sau ghi vừa xong.
  useEffect(() => {
    if (isListFreshAfterWrite) {
      acknowledgeReload(scopeGenAtRender);
    }
  }, [isListFreshAfterWrite, acknowledgeReload, scopeGenAtRender]);

  const awaitingFreshList = syncState.phase === 'awaiting_reload' && !isListFreshAfterWrite;

  const actionsLocked =
    !sessionReady ||
    isSaving ||
    syncState.phase === 'writing' ||
    awaitingFreshList ||
    isListDenied ||
    !levelsQuery.isSuccess;

  const levels = useMemo(
    () => (isListDenied ? [] : (levelsQuery.data ?? [])),
    [isListDenied, levelsQuery.data],
  );

  const editId = modal?.kind === 'edit' ? modal.levelId : null;
  const readyList = levelsQuery.isSuccess && !levelsQuery.isFetching ? settledList : undefined;
  const settledLevel = editId !== null ? readyList?.find((item) => item.id === editId) : undefined;

  // Tạo mức cũng cần danh sách đã tải xong và còn mới, chỉ khác là không cần tìm theo id.
  const isBaseReady = editId !== null ? settledLevel !== undefined : readyList !== undefined;
  const baseStatus: 'ready' | 'loading' | 'unavailable' = isBaseReady
    ? 'ready'
    : !sessionReady || levelsQuery.isFetching
      ? 'loading'
      : 'unavailable';

  const columnOptions = useMemo(
    () =>
      SLA_LEVEL_COLUMNS.map((col) => ({
        value: col,
        label: t(`sla:levels.columns.${col}`),
      })),
    [t],
  );

  const visibleOptionalColumns = useMemo<readonly SlaLevelColumn[]>(() => {
    const allowed = new Set<string>(SLA_LEVEL_COLUMNS);
    const filtered = prefs.columns.filter((col): col is SlaLevelColumn => allowed.has(col));
    return filtered.length > 0 ? filtered : SLA_LEVEL_COLUMNS;
  }, [prefs.columns]);

  const dash = t('sla:emptyValue');

  const columns = useMemo<ResponsiveRecordColumn<SlaLevelDto>[]>(() => {
    const renderCommitment = (commitment: SlaCommitmentDto | null) => {
      if (commitment === null) {
        return (
          <Text component="span" size="sm" c={tokens.colors.muted}>
            {t('sla:levels.notConfigured')}
          </Text>
        );
      }
      const baseText = t('sla:levels.commitmentSummary', {
        response: commitment.response_hours,
        handling: commitment.handling_hours,
        tat: commitment.tat_hours,
      });
      const warnText =
        commitment.early_arrival_warn_minutes !== null
          ? t('sla:levels.commitmentWarnSuffix', {
              minutes: commitment.early_arrival_warn_minutes,
            })
          : '';
      return (
        <Text
          component="span"
          size="sm"
          style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
        >
          {baseText}
          {warnText}
        </Text>
      );
    };

    const nameColumn: ResponsiveRecordColumn<SlaLevelDto> = {
      key: 'name',
      header: t('sla:levels.columns.name'),
      mobile: 'title',
      render: (level) => level.name,
    };

    const optionalMap: Record<SlaLevelColumn, ResponsiveRecordColumn<SlaLevelDto>> = {
      without_part: {
        key: 'without_part',
        header: t('sla:levels.columns.without_part'),
        mobile: 'meta',
        render: (level) => renderCommitment(level.commitments.without_part),
      },
      with_part: {
        key: 'with_part',
        header: t('sla:levels.columns.with_part'),
        mobile: 'meta',
        render: (level) => renderCommitment(level.commitments.with_part),
      },
      active: {
        key: 'active',
        header: t('sla:levels.columns.active'),
        mobile: 'meta',
        render: (level) => (
          <Badge
            component="span"
            variant="light"
            radius="xl"
            styles={{
              root: {
                backgroundColor: level.active
                  ? tokens.colors['success-soft']
                  : tokens.colors['status-discard-bg'],
                color: level.active ? tokens.colors.success : tokens.colors['status-discard-text'],
                textTransform: 'none',
              },
            }}
          >
            {level.active ? t('sla:levels.status.active') : t('sla:levels.status.inactive')}
          </Badge>
        ),
      },
      updated_at: {
        key: 'updated_at',
        header: t('sla:levels.columns.updated_at'),
        mobile: 'hidden',
        render: (level) => formatSlaDateTime(level.updated_at, dash),
      },
    };

    return [nameColumn, ...visibleOptionalColumns.map((col) => optionalMap[col])];
  }, [t, visibleOptionalColumns, dash]);

  const openCreate = () => {
    if (actionsLocked) {
      return;
    }
    openSeqRef.current += 1;
    setSubmitError(null);
    setSavedNotice(null);
    setModal({ kind: 'create', openSeq: openSeqRef.current, scope: scopeGenAtRender });
  };

  const openEdit = (level: SlaLevelDto) => {
    if (actionsLocked) {
      return;
    }
    openSeqRef.current += 1;
    setSubmitError(null);
    setSavedNotice(null);
    setModal({
      kind: 'edit',
      levelId: level.id,
      openSeq: openSeqRef.current,
      scope: scopeGenAtRender,
    });
  };

  const closeModal = () => {
    if (submittingRef.current) {
      return;
    }
    openSeqRef.current += 1;
    setModal(null);
    setSubmitError(null);
  };

  const handleRetryList = () => {
    if (isListDenied) {
      listDenied.retry();
      return;
    }
    void levelsQuery.refetch();
  };

  const handleLoadLatestLevel = async (levelId: number): Promise<SlaLevelDto | null> => {
    const expectedScope = scopeGenAtRender;
    // Màn chưa dựng lại theo phạm vi mới: không đánh dấu cache và không phát GET.
    if (mutations.deps.getScopeGeneration() !== expectedScope) {
      throw new Error('Scope changed');
    }
    // Không chờ giữa hai lệnh: GET mới phải chụp trạng thái đã đánh dấu cũ để khi bị hủy
    // thì cache trở về trạng thái đó, không về bản trước 409.
    void queryClient.invalidateQueries({ queryKey: listKey, exact: true, refetchType: 'none' });
    await levelsQuery.refetch();
    if (mutations.deps.getScopeGeneration() !== expectedScope) {
      throw new Error('Scope changed');
    }
    const settled = readSettledQuery<SlaLevelDto[]>(queryClient, listKey);
    if (settled === undefined) {
      throw new Error('Reload failed');
    }
    return settled.find((item) => item.id === levelId) ?? null;
  };

  const handleModalSubmit = async (payload: LevelFormSubmitPayload) => {
    const expectedScope = scopeGenAtRender;
    const { getScopeGeneration } = mutations.deps;
    const isCurrent = () =>
      getScopeGeneration() === expectedScope && activeModalRef.current?.openSeq === payload.openSeq;

    /** Sau mỗi lần chờ: màn còn và vẫn lượt mở này. Phạm vi đã đổi thì đóng hộp ngay. */
    const checkStillOpen = () => {
      if (!mountedRef.current) {
        return false;
      }
      if (getScopeGeneration() !== expectedScope) {
        setModal(null);
        setSubmitError(null);
        return false;
      }
      return activeModalRef.current?.openSeq === payload.openSeq;
    };

    if (!mountedRef.current || submittingRef.current || !isCurrent()) {
      return;
    }

    // Đọc thẳng cache vì hộp chỉ khóa hoặc đóng ở lần dựng sau. Danh sách bị từ chối,
    // bị đánh dấu cũ, đang tải hay vừa lỗi thì không ghi, cả tạo lẫn sửa.
    const liveList = readSettledQuery<SlaLevelDto[]>(queryClient, listKey);
    if (liveList === undefined) {
      return;
    }

    if (payload.kind === 'edit') {
      const active = activeModalRef.current;
      if (active?.kind !== 'edit' || active.levelId !== payload.id) {
        return;
      }
      if (!liveList.some((item) => item.id === payload.id)) {
        return;
      }
    }

    submittingRef.current = true;
    setIsSaving(true);
    setSubmitError(null);

    try {
      const result =
        payload.kind === 'create'
          ? await mutations.create({ input: payload.input, expectedScope })
          : await mutations.update({ id: payload.id, input: payload.input, expectedScope });

      const isStale =
        payload.kind === 'edit' && result.status === 'error' && isStaleVersionError(result.error);
      // Thế hệ đã đổi thì khóa này có thể đã dựng lại cho phạm vi mới: không đụng vào cache.
      // Chỉ màn hay lượt đổi thì vẫn đánh dấu, vì bản trên máy chủ đã đổi thật.
      if (isStale && getScopeGeneration() === expectedScope) {
        // GET nền phát trước 409 về sau sẽ xóa dấu cũ. Hủy nó trước, vì hủy đưa cache về trạng
        // thái lúc GET bắt đầu, rồi mới đánh dấu cũ. Vẫn giữ khóa gửi trong lúc chờ.
        await queryClient.cancelQueries({ queryKey: listKey, exact: true });
        if (getScopeGeneration() === expectedScope) {
          // Chưa có dữ liệu thì GET vừa bị hủy phải được phát lại, không thì màn kẹt ở đang tải.
          void queryClient.invalidateQueries({
            queryKey: listKey,
            exact: true,
            refetchType: queryClient.getQueryData(listKey) === undefined ? 'active' : 'none',
          });
        }
      }
      if (!checkStillOpen()) {
        return;
      }

      if (result.status === 'succeeded') {
        setModal(null);
        setSubmitError(null);
        if (queryClient.getQueryData(listKey) !== undefined) {
          setSavedNotice(
            payload.kind === 'create'
              ? { kind: 'created' }
              : { kind: 'updated', name: result.data.name },
          );
        }
      } else if (result.status === 'error') {
        if (isStale) {
          setStaleDetectedSeq((prev) => prev + 1);
        } else {
          setSubmitError(result.error);
        }
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setIsSaving(false);
      }
    }
  };

  const rowActions: ResponsiveRecordAction<SlaLevelDto>[] = [
    {
      key: 'edit',
      label: t('sla:levels.actions.edit'),
      ariaLabel: (level) => t('sla:levels.actions.editLevel', { name: level.name }),
      icon: <IconPencil size={14} aria-hidden="true" />,
      disabled: () => actionsLocked,
      onClick: openEdit,
    },
  ];

  const listError = isListDenied
    ? listDenied.deniedError
    : awaitingFreshList
      ? null
      : levelsQuery.isError
        ? levelsQuery.error
        : null;
  // GET đã xong nhưng chưa mới hơn mốc ghi: không tự thoát được, phải cho tải lại.
  const isListIdle = levelsQuery.isSuccess && !isListDenied && !levelsQuery.isFetching;
  const showAwaitingReloadAlert = awaitingFreshList && (levelsQuery.isError || isListIdle);

  return (
    <Stack gap="xl">
      <Stack gap={4}>
        <Title order={1}>{t('sla:title')}</Title>
        <Text size="sm" c={tokens.colors.muted}>
          {t('sla:subtitle')}
        </Text>
      </Stack>

      <Stack gap="md">
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <Group gap="sm" align="baseline" wrap="wrap">
            <Title order={2}>{t('sla:levels.sectionTitle')}</Title>
            {levelsQuery.isSuccess && !isListDenied ? (
              <Text size="sm" c={tokens.colors.muted} data-testid="sla-levels-count">
                {t('sla:levels.summaryCount', { count: levels.length })}
              </Text>
            ) : null}
          </Group>

          <Group gap="sm" wrap="wrap">
            <ListPreferences
              state={prefs}
              options={columnOptions}
              filters={{}}
              onReset={() => {}}
            />
            <Button
              type="button"
              leftSection={<IconPlus size={16} aria-hidden="true" />}
              className="vpm-touch-control"
              disabled={actionsLocked}
              data-testid="sla-level-create-btn"
              onClick={openCreate}
            >
              {t('sla:levels.actions.create')}
            </Button>
          </Group>
        </Group>

        {savedNotice !== null && !isListDenied ? (
          <div data-testid="sla-levels-saved-notice">
            <AdminAlert variant="success">
              {savedNotice.kind === 'created'
                ? t('sla:levels.createdNotice')
                : t('sla:levels.savedNotice', { name: savedNotice.name })}
            </AdminAlert>
          </div>
        ) : null}

        {showAwaitingReloadAlert ? (
          <div data-testid="sla-levels-awaiting-reload">
            <AdminAlert
              variant="warning"
              action={
                <Button
                  type="button"
                  variant="default"
                  className="vpm-touch-control"
                  data-testid="sla-levels-retry-reload"
                  onClick={() => void levelsQuery.refetch()}
                >
                  {t('sla:levels.reloadList')}
                </Button>
              }
            >
              {t('sla:levels.awaitingReload')}
            </AdminAlert>
          </div>
        ) : null}

        <ListStates
          isLoading={!isListDenied && levelsQuery.isPending}
          error={listError}
          onRetry={handleRetryList}
          isEmpty={levels.length === 0}
          emptyMessage={t('sla:levels.empty')}
          hasFilters={false}
          loadingRows={4}
        >
          <ResponsiveRecords
            records={levels}
            getKey={(level) => level.id}
            getTestId={(level) => `sla-level-row-${level.id}`}
            columns={columns}
            actions={rowActions}
            actionsHeader={t('sla:levels.columns.actions')}
          />
        </ListStates>
      </Stack>

      <CustomerConfigPanel />

      {modal !== null ? (
        <LevelFormModal
          key={
            modal.kind === 'edit'
              ? `edit-${modal.levelId}-${modal.openSeq}`
              : `create-${modal.openSeq}`
          }
          target={modal}
          settledLevel={settledLevel}
          baseStatus={baseStatus}
          isSubmitting={isSaving}
          submitError={submitError}
          staleDetectedSeq={staleDetectedSeq}
          onLoadLatest={() =>
            modal.kind === 'edit' ? handleLoadLatestLevel(modal.levelId) : Promise.resolve(null)
          }
          onRetryBase={handleRetryList}
          onClose={closeModal}
          onSubmit={(payload) => void handleModalSubmit(payload)}
        />
      ) : null}
    </Stack>
  );
}
