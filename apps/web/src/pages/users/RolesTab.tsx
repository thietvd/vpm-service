import { ActionIcon, Button, Group, Stack, Text } from '@mantine/core';
import { IconPencil, IconPlus, IconX } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import type { RoleDto } from '@vpm/shared';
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
import { rolesKeys, useListRoles, useRoleMutations } from '../../queries/roles';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { ADMIN_ROLE_CODE } from './role-form';
import { RoleFormModal, type RoleFormSubmitPayload, type RoleModalTarget } from './RoleFormModal';
import { toSourceState, useDeniedQuery } from './useDeniedQuery';
import { useLatestRecord } from './useLatestRecord';
import {
  AD01_COLUMNS,
  buildAd01Filters,
  formatUserDateTime,
  roleDisplayName,
} from './user-helpers';

const ROLE_COLUMNS = ['code', 'permissions', 'updated_at'] as const;
type RoleColumn = (typeof ROLE_COLUMNS)[number];

const NO_FILTERS = {};

const WRAPPABLE_NOTICE_STYLE = {
  display: 'inline-block',
  maxWidth: '100%',
  overflowWrap: 'anywhere' as const,
  wordBreak: 'break-word' as const,
};

export function RolesTab() {
  const { t, i18n } = useTranslation(['users', 'preferences', 'common', 'errors']);
  const language = i18n.language;
  const queryClient = useQueryClient();
  const { ready: sessionReady, userId } = useSessionReady({ permission: 'role.manage' });
  const mountedRef = useRef(true);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const mutations = useRoleMutations();
  const { syncState, acknowledgeReload, scopeGenAtRender } = mutations;
  const blockingSessionSync =
    syncState.phase === 'refreshing_session' || syncState.phase === 'session_refresh_failed';
  const sourcesEnabled = sessionReady && !blockingSessionSync;

  const [modal, setModal] = useState<RoleModalTarget | null>(null);
  const [savedRole, setSavedRole] = useState<RoleDto | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [conflictSeq, setConflictSeq] = useState<number | null>(null);
  const [isRetryingSession, setIsRetryingSession] = useState(false);

  const openSeqRef = useRef(0);
  const submittingRef = useRef(false);
  const activeModalRef = useRef<RoleModalTarget | null>(null);
  useInsertionEffect(() => {
    activeModalRef.current = modal;
  }, [modal]);

  const listKey = rolesKeys.listRoles(userId);
  const denied = useDeniedQuery(listKey);
  const rolesQuery = useListRoles(sourcesEnabled && denied.deniedError === null);
  const source = toSourceState(rolesQuery, denied);
  const roles = source.data;

  const editId = modal?.kind === 'edit' ? modal.base.id : null;
  const latest = useLatestRecord<RoleDto[], RoleDto>({
    queryKey: listKey,
    query: rolesQuery,
    pick: (items) => items.find((role) => role.id === editId),
  });

  // Lưu từ thẻ này lọc lại filters_json đang có, nên phải khai đủ bộ lọc của thẻ Người dùng.
  const allowedFilters = useMemo(() => buildAd01Filters(roles, true), [roles]);
  const prefs = useListPreferences({
    screenCode: 'AD-01',
    tableKey: 'roles',
    allowedColumns: AD01_COLUMNS,
    allowedFilters,
    sourcesReady: source.isReady,
  });

  // Đổi phạm vi, hoặc danh sách bị từ chối, thì bỏ hộp cùng nháp và lỗi của nó.
  const isDenied = denied.deniedError !== null;
  if (modal !== null && (modal.scope !== scopeGenAtRender || isDenied)) {
    setModal(null);
    setSubmitError(null);
  }
  // Xóa hẳn chứ không chỉ ẩn, vì bấm thử lại là hết trạng thái bị từ chối dù chưa đọc lại được.
  if (savedRole !== null && isDenied) {
    setSavedRole(null);
  }

  const isListFreshAfterWrite =
    syncState.phase === 'awaiting_reload' &&
    source.isReady &&
    !rolesQuery.isFetching &&
    queryClient.getQueryState(listKey)?.isInvalidated === false &&
    rolesQuery.dataUpdatedAt > syncState.writeCompletedAt;

  // Chạy cả khi quay lại thẻ và khi GET sau ghi vừa xong.
  useEffect(() => {
    if (isListFreshAfterWrite) {
      acknowledgeReload(scopeGenAtRender);
    }
  }, [isListFreshAfterWrite, acknowledgeReload, scopeGenAtRender]);

  const awaitingFreshList = syncState.phase === 'awaiting_reload' && !isListFreshAfterWrite;
  const actionsLocked =
    !sourcesEnabled ||
    isSaving ||
    syncState.phase === 'writing' ||
    awaitingFreshList ||
    !source.isReady;

  const columnOptions = useMemo(
    () => ROLE_COLUMNS.map((col) => ({ value: col, label: t(`users:roles.columns.${col}`) })),
    [t],
  );

  const columns = useMemo<ResponsiveRecordColumn<RoleDto>[]>(() => {
    const renderers: Record<RoleColumn, (role: RoleDto) => string> = {
      code: (role) => role.code,
      permissions: (role) => t('users:roles.permissionCount', { count: role.permissions.length }),
      updated_at: (role) => formatUserDateTime(role.updated_at, t('users:emptyValue')),
    };
    return [
      {
        key: 'name',
        header: t('users:roles.columns.name'),
        mobile: 'title',
        render: (role) => (
          <>
            {roleDisplayName(role, language)}
            {role.code === ADMIN_ROLE_CODE ? (
              <Text component="span" display="block" size="xs" c={tokens.colors.muted}>
                {t('users:roles.protected')}
              </Text>
            ) : null}
          </>
        ),
      },
      ...ROLE_COLUMNS.filter((col) => prefs.columns.includes(col)).map(
        (col): ResponsiveRecordColumn<RoleDto> => ({
          key: col,
          header: t(`users:roles.columns.${col}`),
          mobile: 'meta',
          render: renderers[col],
        }),
      ),
    ];
  }, [t, language, prefs.columns]);

  const openModal = (next: { kind: 'create' } | { kind: 'edit'; base: RoleDto }) => {
    if (actionsLocked || (next.kind === 'edit' && next.base.code === ADMIN_ROLE_CODE)) {
      return;
    }
    openSeqRef.current += 1;
    setSubmitError(null);
    setConflictSeq(null);
    setModal({ ...next, openSeq: openSeqRef.current, scope: scopeGenAtRender });
  };

  // Hộp của lượt trước có thể còn giữ callback, nên chỉ nhận lời gọi của lượt đang mở.
  const isActiveOpen = (openSeq: number) => activeModalRef.current?.openSeq === openSeq;

  const closeModal = (openSeq: number) => {
    if (submittingRef.current || !isActiveOpen(openSeq)) {
      return;
    }
    setModal(null);
    setSubmitError(null);
  };

  const handleLatestLoaded = (openSeq: number) => {
    if (!isActiveOpen(openSeq)) {
      return;
    }
    setConflictSeq(null);
    setSubmitError(null);
  };

  const handleSubmit = async (payload: RoleFormSubmitPayload) => {
    const expectedScope = scopeGenAtRender;
    const { getScopeGeneration } = mutations.deps;
    const targetId = payload.kind === 'edit' ? payload.id : null;
    const isCurrent = () => {
      const active = activeModalRef.current;
      return (
        getScopeGeneration() === expectedScope &&
        active !== null &&
        active.openSeq === payload.openSeq &&
        (active.kind === 'edit' ? active.base.id : null) === targetId
      );
    };
    if (!mountedRef.current || submittingRef.current || !isCurrent()) {
      return;
    }
    // Bị từ chối thì cache mất ngay, còn hộp chỉ đóng ở lần dựng sau.
    if (queryClient.getQueryData(listKey) === undefined) {
      return;
    }

    submittingRef.current = true;
    setIsSaving(true);
    setSubmitError(null);
    try {
      const result =
        payload.kind === 'create'
          ? await mutations.create({ input: payload.input, expectedScope })
          : await mutations.update({
              id: payload.id,
              code: payload.code,
              input: payload.input,
              expectedScope,
            });
      if (!mountedRef.current || !isCurrent()) {
        return;
      }
      if (result.status === 'succeeded' || result.status === 'session_refresh_failed') {
        setSavedRole(result.data);
        setModal(null);
      } else if (result.status === 'error') {
        if (payload.kind === 'edit' && isStaleVersionError(result.error)) {
          // Đánh dấu cũ trước, để hộp không lấy nhầm bản đang có trong cache.
          void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
          setConflictSeq(payload.openSeq);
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

  const handleRetrySession = async () => {
    setIsRetryingSession(true);
    try {
      await mutations.retrySessionRefresh(scopeGenAtRender);
    } finally {
      if (mountedRef.current) {
        setIsRetryingSession(false);
      }
    }
  };

  const rowActions: ResponsiveRecordAction<RoleDto>[] = [
    {
      key: 'edit',
      label: t('users:roles.actions.edit'),
      ariaLabel: (role) =>
        t(
          role.code === ADMIN_ROLE_CODE
            ? 'users:roles.actions.editProtected'
            : 'users:roles.actions.editRole',
          { name: roleDisplayName(role, language) },
        ),
      icon: <IconPencil size={14} aria-hidden="true" />,
      disabled: (role) => actionsLocked || role.code === ADMIN_ROLE_CODE,
      onClick: (role) => openModal({ kind: 'edit', base: role }),
    },
  ];

  const listError = denied.deniedError ?? rolesQuery.error;
  // GET đã xong nhưng chưa mới hơn mốc ghi: không tự thoát được, phải cho tải lại.
  const isListIdle = source.isReady && !rolesQuery.isFetching;
  const savedName = savedRole !== null ? roleDisplayName(savedRole, language) : null;

  const renderNotice = () => {
    if (syncState.phase === 'session_refresh_failed') {
      return (
        <AdminAlert
          variant="warning"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              loading={isRetryingSession}
              onClick={() => void handleRetrySession()}
            >
              {t('users:users.actions.retrySession')}
            </Button>
          }
        >
          <span style={WRAPPABLE_NOTICE_STYLE}>
            {savedName !== null
              ? t('users:roles.notices.savedSessionFailed', { name: savedName })
              : t('users:users.notices.savedSessionFailedGeneric')}
          </span>
        </AdminAlert>
      );
    }
    if (awaitingFreshList && (listError !== null || isListIdle)) {
      return (
        <AdminAlert
          variant="warning"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={source.retry}
            >
              {t('users:users.actions.retryReload')}
            </Button>
          }
        >
          <span style={WRAPPABLE_NOTICE_STYLE}>
            {savedName !== null
              ? t('users:roles.notices.savedReloadFailed', { name: savedName })
              : t('users:roles.notices.savedReloadFailedGeneric')}
          </span>
        </AdminAlert>
      );
    }
    if (savedName !== null && !blockingSessionSync) {
      return (
        <AdminAlert
          variant="success"
          action={
            <ActionIcon
              type="button"
              variant="subtle"
              color="gray"
              className="vpm-touch-control"
              aria-label={t('common:close')}
              onClick={() => setSavedRole(null)}
            >
              <IconX size={16} aria-hidden="true" />
            </ActionIcon>
          }
        >
          <span style={WRAPPABLE_NOTICE_STYLE}>
            {t('users:roles.notices.saved', { name: savedName })}
          </span>
        </AdminAlert>
      );
    }
    return null;
  };

  return (
    <Stack gap="md">
      <Group justify="flex-end" wrap="wrap" gap="xs">
        <ListPreferences
          state={prefs}
          options={columnOptions}
          filters={NO_FILTERS}
          onReset={() => {}}
        />
        <Button
          type="button"
          className="vpm-touch-control"
          disabled={actionsLocked}
          leftSection={<IconPlus size={16} aria-hidden="true" />}
          onClick={() => openModal({ kind: 'create' })}
        >
          {t('users:roles.actions.create')}
        </Button>
      </Group>

      {renderNotice()}

      {source.isReady && !blockingSessionSync ? (
        <Text size="sm" c={tokens.colors.muted} data-testid="roles-total">
          {t('users:roles.summaryCount', { count: roles?.length ?? 0 })}
        </Text>
      ) : null}

      {syncState.phase === 'session_refresh_failed' ? null : (
        <ListStates
          isLoading={blockingSessionSync || source.isPending}
          error={blockingSessionSync ? null : listError}
          onRetry={source.retry}
          isEmpty={(roles ?? []).length === 0}
          emptyMessage={t('users:roles.empty')}
        >
          <ResponsiveRecords
            records={roles ?? []}
            getKey={(role) => role.id}
            getTestId={(role) => `role-row-${role.id}`}
            columns={columns}
            actions={rowActions}
            actionsHeader={t('users:roles.columns.actions')}
          />
        </ListStates>
      )}

      {/* Ngoài ListStates, để danh sách lỗi không gỡ hộp đang sửa. */}
      {modal !== null ? (
        <RoleFormModal
          key={modal.openSeq}
          target={modal}
          hasConflict={conflictSeq === modal.openSeq}
          latest={latest}
          isSubmitting={isSaving}
          submitError={submitError}
          onLatestLoaded={() => handleLatestLoaded(modal.openSeq)}
          onClose={() => closeModal(modal.openSeq)}
          onSubmit={(payload) => void handleSubmit(payload)}
        />
      ) : null}
    </Stack>
  );
}
