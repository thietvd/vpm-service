import {
  ActionIcon,
  Badge,
  Button,
  Card,
  Group,
  Pagination,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconKey, IconPencil, IconPlus, IconSearch, IconX } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import type { ListUsersQuery, UserDto } from '@vpm/shared';
import {
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { isStaleVersionError } from '../../api/stale-version';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { ListStates } from '../../components/admin/ListStates';
import {
  ResponsiveRecords,
  type ResponsiveRecordAction,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { ListPreferences } from '../../components/ListPreferences';
import { translateApiError } from '../../i18n/api-error';
import { orgKeys, useListStations, useListUsers } from '../../queries/org';
import { useListPreferences } from '../../queries/preferences';
import { rolesKeys, useListRoles } from '../../queries/roles';
import { readSettledQuery } from '../../queries/settled-query';
import { teamsKeys, useListTeams } from '../../queries/teams';
import { useGetUser, usersKeys, useUserMutations } from '../../queries/users';
import { useSession } from '../../session/useSession';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { ResetPasswordModal, type ResetPasswordTarget } from './ResetPasswordModal';
import { TempPasswordDialog } from './TempPasswordDialog';
import { SourceError } from './SourceError';
import { toSourceState, useDeniedQuery } from './useDeniedQuery';
import { useSettledQuery } from './useSettledQuery';
import { UserFormModal, type UserFormSubmitPayload, type UserModalTarget } from './UserFormModal';
import {
  AD01_COLUMNS,
  buildAd01Filters,
  formatUserDateTime,
  missingPermissionText,
  roleCodeLabel,
  roleDisplayName,
  USER_COLUMNS,
  USERS_PAGE_SIZE,
  type UserColumn,
} from './user-helpers';

/** Nằm ngoài miền mã vai trò, vì vai trò được phép có mã "ALL". */
const ALL = '__all__';

const WRAPPABLE_NOTICE_STYLE = {
  display: 'inline-block',
  maxWidth: '100%',
  overflowWrap: 'anywhere' as const,
  wordBreak: 'break-word' as const,
};

const SELECT_CLASS_NAMES = { input: 'vpm-touch-input', option: 'vpm-touch-control' };
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

interface UserFilters {
  q: string;
  role: string | null;
  stationId: number | null;
  locked: boolean | null;
}

const EMPTY_FILTERS: UserFilters = { q: '', role: null, stationId: null, locked: null };

/** Chỉ sống trong state của thẻ này, đến khi đóng hộp, đổi phạm vi hoặc chuyển mục lịch sử. */
interface TempSecret {
  username: string;
  password: string;
  scope: number;
  locationKey: string;
}

type SavedNotice = { kind: 'saved' | 'passwordReset'; name: string };

interface FilterOption {
  value: string;
  label: string;
}

/**
 * Select của Mantine nhớ nhãn của giá trị đang chọn dù nguồn đã bị xóa. Giá trị không còn trong
 * nguồn thì thêm lựa chọn có nhãn trung tính, để nhãn cũ không hiện lại.
 */
function withCurrentOption(
  options: FilterOption[],
  value: string,
  fallbackLabel: string,
): FilterOption[] {
  return options.some((option) => option.value === value)
    ? options
    : [...options, { value, label: fallbackLabel }];
}

export function UsersTab() {
  const { t, i18n } = useTranslation(['users', 'preferences', 'common', 'errors']);
  const language = i18n.language;
  const { can } = useSession();
  const queryClient = useQueryClient();
  const isDesktop = useMediaQuery('(min-width: 48em)', false, { getInitialValueInEffect: false });
  const { ready: sessionReady, userId } = useSessionReady({ permission: 'user.manage' });
  const { key: locationKey } = useLocation();
  const mountedRef = useRef(true);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const canManageRoles = can('role.manage');

  const mutations = useUserMutations();
  const { syncState, acknowledgeReload, scopeGenAtRender } = mutations;
  const blockingSessionSync =
    syncState.phase === 'refreshing_session' || syncState.phase === 'session_refresh_failed';
  const sourcesEnabled = sessionReady && !blockingSessionSync;

  const [filters, setFilters] = useState<UserFilters>(EMPTY_FILTERS);
  const [searchDraft, setSearchDraft] = useState('');
  const [page, setPage] = useState(1);
  const [filtersInitialized, setFiltersInitialized] = useState(false);
  const [savedNotice, setSavedNotice] = useState<SavedNotice | null>(null);
  const [isRetryingSession, setIsRetryingSession] = useState(false);
  const [modal, setModal] = useState<UserModalTarget | null>(null);
  const [resetTarget, setResetTarget] = useState<ResetPasswordTarget | null>(null);
  const [secret, setSecret] = useState<TempSecret | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [conflictSeq, setConflictSeq] = useState<number | null>(null);
  const [detailError, setDetailError] = useState<unknown>(null);

  const openSeqRef = useRef(0);
  const submittingRef = useRef(false);
  const activeModalRef = useRef<UserModalTarget | null>(null);
  const activeResetRef = useRef<ResetPasswordTarget | null>(null);
  const locationKeyRef = useRef(locationKey);
  useInsertionEffect(() => {
    activeModalRef.current = modal;
    activeResetRef.current = resetTarget;
    locationKeyRef.current = locationKey;
  }, [modal, resetTarget, locationKey]);

  const rolesDenied = useDeniedQuery(rolesKeys.listRoles(userId));
  const rolesSource = toSourceState(
    useListRoles(sourcesEnabled && rolesDenied.deniedError === null),
    rolesDenied,
  );
  const stationsDenied = useDeniedQuery(orgKeys.listStations(userId));
  const stationsSource = toSourceState(
    useListStations(sourcesEnabled && stationsDenied.deniedError === null),
    stationsDenied,
  );
  const teamsDenied = useDeniedQuery(teamsKeys.listTeams(userId));
  const teamsSource = toSourceState(
    useListTeams(undefined, sourcesEnabled && teamsDenied.deniedError === null),
    teamsDenied,
  );
  const roles = rolesSource.data;

  const allowedFilters = useMemo(
    () => buildAd01Filters(roles, canManageRoles),
    [roles, canManageRoles],
  );
  const prefs = useListPreferences({
    screenCode: 'AD-01',
    tableKey: 'users',
    allowedColumns: AD01_COLUMNS,
    allowedFilters,
    sourcesReady: canManageRoles ? rolesSource.isReady : true,
  });

  // Áp bộ lọc đã lưu đúng một lần. GET vai trò lỗi thì prefs.isPending không bao giờ tắt,
  // nên bắt đầu bằng bộ lọc rỗng thay vì chờ.
  const rolesFailed = canManageRoles && rolesSource.isFailed;
  if (!filtersInitialized && (rolesFailed || !prefs.isPending)) {
    setFiltersInitialized(true);
    if (!rolesFailed) {
      const { locked, role } = prefs.filters;
      setFilters((prev) => ({
        ...prev,
        locked: typeof locked === 'boolean' ? locked : null,
        role: typeof role === 'string' ? role : null,
      }));
    }
  }

  const listQuery = useMemo<Partial<ListUsersQuery>>(() => {
    const next: Partial<ListUsersQuery> = { page, page_size: USERS_PAGE_SIZE };
    if (filters.q !== '') {
      next.q = filters.q;
    }
    if (filters.role !== null) {
      next.role = filters.role;
    }
    if (filters.stationId !== null) {
      next.station_id = filters.stationId;
    }
    if (filters.locked !== null) {
      next.locked = filters.locked;
    }
    return next;
  }, [page, filters]);
  const listKey = orgKeys.listUsers(userId, listQuery);
  const listDenied = useDeniedQuery(listKey);
  const isListDenied = listDenied.deniedError !== null;
  const usersQuery = useListUsers(listQuery, sourcesEnabled && filtersInitialized && !isListDenied);

  const totalPages = Math.max(1, Math.ceil((usersQuery.data?.total ?? 0) / USERS_PAGE_SIZE));
  if (usersQuery.isSuccess && !usersQuery.isFetching && page > totalPages) {
    setPage(totalPages);
  }

  const editId = modal?.kind === 'edit' ? modal.userId : null;
  const detailKey = usersKeys.getUser(userId, editId);
  const detailDenied = useDeniedQuery(detailKey);
  const detailQuery = useGetUser(editId, sourcesEnabled && detailDenied.deniedError === null);
  const settledDetail = useSettledQuery<UserDto>(detailKey);
  // Lần dựng đầu cache còn "xong" dù sắp tải lại hoặc đang tạm dừng, nên phải hỏi thêm fetchStatus.
  const settledUser =
    editId !== null && detailQuery.fetchStatus === 'idle' && settledDetail?.id === editId
      ? settledDetail
      : undefined;
  const isDetailLoading = !sourcesEnabled || detailQuery.isFetching;
  const baseStatus =
    settledUser !== undefined ? 'ready' : isDetailLoading ? 'loading' : 'unavailable';

  // Đổi phạm vi, hoặc nguồn của hộp sửa bị từ chối, thì bỏ hộp cùng nháp và lỗi của nó.
  if (modal !== null && modal.scope !== scopeGenAtRender) {
    setModal(null);
    setSubmitError(null);
  } else if (editId !== null && (detailDenied.deniedError !== null || isListDenied)) {
    setModal(null);
    setSubmitError(null);
    setDetailError(detailDenied.deniedError);
  }

  if (resetTarget !== null && resetTarget.scope !== scopeGenAtRender) {
    setResetTarget(null);
    setSubmitError(null);
  }
  const secretIsCurrent =
    secret !== null && secret.scope === scopeGenAtRender && secret.locationKey === locationKey;
  if (secret !== null && !secretIsCurrent) {
    setSecret(null);
  }

  const isListFreshAfterWrite =
    syncState.phase === 'awaiting_reload' &&
    !isListDenied &&
    usersQuery.status === 'success' &&
    !usersQuery.isFetching &&
    queryClient.getQueryState(listKey)?.isInvalidated === false &&
    usersQuery.dataUpdatedAt > syncState.writeCompletedAt;

  // Chạy cả khi quay lại màn và khi GET sau ghi vừa xong.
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
    isListDenied ||
    !usersQuery.isSuccess;

  const stations = stationsSource.data;
  const stationsById = useMemo(
    () => new Map((stations ?? []).map((station) => [station.id, station.name])),
    [stations],
  );
  const teams = teamsSource.data;
  const teamsById = useMemo(
    () => new Map((teams ?? []).map((team) => [team.id, team.name])),
    [teams],
  );
  const stationsLoaded = stations !== undefined;
  const teamsLoaded = teams !== undefined;

  const columnOptions = useMemo(
    () => USER_COLUMNS.map((col) => ({ value: col, label: t(`users:users.columns.${col}`) })),
    [t],
  );

  const columns = useMemo<ResponsiveRecordColumn<UserDto>[]>(() => {
    const dash = t('users:emptyValue');
    const stationsText = (user: UserDto): string => {
      if (user.all_stations) {
        return t('users:users.allStations');
      }
      if (user.station_ids.length === 0 || !stationsLoaded) {
        return dash;
      }
      const names = user.station_ids.map(
        (id) => stationsById.get(id) ?? t('users:users.unknownStation'),
      );
      return [...new Set(names)].join(', ');
    };
    const teamText = (user: UserDto): string => {
      if (user.team_id === null || !teamsLoaded) {
        return dash;
      }
      return teamsById.get(user.team_id) ?? t('users:users.unknownTeam');
    };
    const renderers: Record<UserColumn, Omit<ResponsiveRecordColumn<UserDto>, 'key' | 'header'>> = {
      username: { mobile: 'meta', render: (user) => user.username },
      roles: {
        mobile: 'meta',
        render: (user) =>
          user.roles.map((code) => roleCodeLabel(t, code, roles, language)).join(', ') || dash,
      },
      stations: { mobile: 'meta', render: stationsText },
      team: { mobile: 'meta', render: teamText },
      locked: {
        mobile: 'meta',
        render: (user) => (
          <Badge
            component="span"
            variant="light"
            color={user.locked ? 'red' : 'teal'}
            style={{ minWidth: 'max-content' }}
          >
            {user.locked ? t('users:users.status.locked') : t('users:users.status.active')}
          </Badge>
        ),
      },
      last_login_at: {
        mobile: 'hidden',
        render: (user) => formatUserDateTime(user.last_login_at, dash),
      },
      updated_at: {
        mobile: 'hidden',
        render: (user) => formatUserDateTime(user.updated_at, dash),
      },
    };
    const visible = USER_COLUMNS.filter((col) => prefs.columns.includes(col));
    return [
      {
        key: 'full_name',
        header: t('users:users.columns.full_name'),
        mobile: 'title',
        render: (user) => user.full_name,
      },
      ...visible.map((col) => ({
        key: col,
        header: t(`users:users.columns.${col}`),
        ...renderers[col],
      })),
    ];
  }, [t, language, roles, stationsById, stationsLoaded, teamsById, teamsLoaded, prefs.columns]);

  const changeFilters = (patch: Partial<UserFilters>) => {
    setFiltersInitialized(true);
    setFilters((prev) => ({ ...prev, ...patch }));
    setPage(1);
  };

  const clearFilters = () => {
    setSearchDraft('');
    changeFilters(EMPTY_FILTERS);
  };

  const handleSearch = (event: FormEvent) => {
    event.preventDefault();
    changeFilters({ q: searchDraft.trim() });
  };

  const handleRetryList = () => {
    if (isListDenied) {
      listDenied.retry();
      return;
    }
    void usersQuery.refetch();
  };

  const openModal = (next: { kind: 'create' } | { kind: 'edit'; userId: number }) => {
    if (actionsLocked) {
      return;
    }
    openSeqRef.current += 1;
    setSubmitError(null);
    setDetailError(null);
    setConflictSeq(null);
    detailDenied.retry();
    setModal({ ...next, openSeq: openSeqRef.current, scope: scopeGenAtRender });
  };

  const closeModal = () => {
    if (submittingRef.current) {
      return;
    }
    setModal(null);
    setSubmitError(null);
  };

  const openReset = (user: UserDto) => {
    if (actionsLocked || user.id === userId) {
      return;
    }
    openSeqRef.current += 1;
    setSubmitError(null);
    setDetailError(null);
    setResetTarget({
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      openSeq: openSeqRef.current,
      scope: scopeGenAtRender,
    });
  };

  const closeReset = () => {
    if (submittingRef.current) {
      return;
    }
    setResetTarget(null);
    setSubmitError(null);
  };

  const handleLatestLoaded = () => {
    setConflictSeq(null);
    setSubmitError(null);
  };

  const handleSubmit = async (payload: UserFormSubmitPayload) => {
    const expectedScope = scopeGenAtRender;
    const { getScopeGeneration } = mutations.deps;
    const isCurrent = () =>
      getScopeGeneration() === expectedScope && activeModalRef.current?.openSeq === payload.openSeq;
    if (!mountedRef.current || submittingRef.current || !isCurrent()) {
      return;
    }
    if (payload.kind === 'edit') {
      const active = activeModalRef.current;
      if (active?.kind !== 'edit' || active.userId !== payload.id) {
        return;
      }
      const live = readSettledQuery<UserDto>(queryClient, usersKeys.getUser(userId, payload.id));
      if (live?.id !== payload.id) {
        // useSettledQuery đã chuyển hộp sang "chưa có bản mới nhất".
        return;
      }
      if (live.version !== payload.base.version) {
        setConflictSeq(payload.openSeq);
        return;
      }
    }

    submittingRef.current = true;
    setIsSaving(true);
    setSubmitError(null);
    const box: { value: string | null } = { value: null };
    try {
      const result =
        payload.kind === 'create'
          ? await mutations.create({
              input: payload.input,
              expectedScope,
              onTempPassword: (value) => {
                box.value = value;
              },
            })
          : await mutations.update({ id: payload.id, input: payload.input, expectedScope });
      if (!mountedRef.current || !isCurrent()) {
        return;
      }
      if (result.status === 'succeeded' || result.status === 'session_refresh_failed') {
        const saved = 'user' in result.data ? result.data.user : result.data;
        if (box.value !== null) {
          setSecret({
            username: saved.username,
            password: box.value,
            scope: expectedScope,
            locationKey: locationKeyRef.current,
          });
        }
        setSavedNotice({ kind: 'saved', name: saved.full_name });
        setModal(null);
      } else if (result.status === 'error') {
        if (payload.kind === 'edit' && isStaleVersionError(result.error)) {
          void queryClient.invalidateQueries({
            queryKey: usersKeys.getUser(userId, payload.id),
            exact: true,
          });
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

  const handleReset = async (target: ResetPasswordTarget) => {
    const expectedScope = scopeGenAtRender;
    const { getScopeGeneration } = mutations.deps;
    const isCurrent = () =>
      getScopeGeneration() === expectedScope &&
      activeResetRef.current?.openSeq === target.openSeq &&
      activeResetRef.current.id === target.id;
    if (!mountedRef.current || submittingRef.current || target.id === userId || !isCurrent()) {
      return;
    }

    submittingRef.current = true;
    setIsSaving(true);
    setSubmitError(null);
    const box: { value: string | null } = { value: null };
    try {
      const result = await mutations.resetPassword({
        id: target.id,
        expectedScope,
        onTempPassword: (value) => {
          box.value = value;
        },
      });
      if (!mountedRef.current || !isCurrent()) {
        return;
      }
      if (result.status === 'succeeded' && box.value !== null) {
        setSecret({
          username: target.username,
          password: box.value,
          scope: expectedScope,
          locationKey: locationKeyRef.current,
        });
        setSavedNotice({ kind: 'passwordReset', name: target.full_name });
        setResetTarget(null);
      } else if (result.status === 'error') {
        setSubmitError(result.error);
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setIsSaving(false);
      }
    }
  };

  const rowActions: ResponsiveRecordAction<UserDto>[] = [
    {
      key: 'edit',
      label: t('users:users.actions.edit'),
      ariaLabel: (user) => t('users:users.actions.editUser', { name: user.full_name }),
      icon: <IconPencil size={14} aria-hidden="true" />,
      disabled: () => actionsLocked,
      onClick: (user) => openModal({ kind: 'edit', userId: user.id }),
    },
    {
      key: 'reset',
      label: t('users:users.actions.reset'),
      ariaLabel: (user) =>
        user.id === userId
          ? t('users:users.actions.resetSelf')
          : t('users:users.actions.resetUser', { name: user.full_name }),
      icon: <IconKey size={14} aria-hidden="true" />,
      disabled: (user) => actionsLocked || user.id === userId,
      onClick: openReset,
    },
  ];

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

  const roleValue = filters.role ?? ALL;
  const roleOptions = withCurrentOption(
    [
      { value: ALL, label: t('users:users.filters.allRoles') },
      ...(roles ?? []).map((role) => ({
        value: role.code,
        label: roleDisplayName(role, language),
      })),
    ],
    roleValue,
    t('users:users.filters.currentRole'),
  );
  const stationValue = filters.stationId === null ? ALL : String(filters.stationId);
  const stationOptions = withCurrentOption(
    [
      { value: ALL, label: t('users:users.filters.allStations') },
      ...(stations ?? []).map((station) => ({ value: String(station.id), label: station.name })),
    ],
    stationValue,
    t('users:users.filters.currentStation'),
  );

  const hasFilters =
    filters.q !== '' ||
    filters.role !== null ||
    filters.stationId !== null ||
    filters.locked !== null;
  const users = isListDenied ? [] : (usersQuery.data?.items ?? []);
  const listError = listDenied.deniedError ?? usersQuery.error;
  // GET đã xong nhưng chưa mới hơn mốc ghi: không tự thoát được, phải cho tải lại.
  const isListIdle = usersQuery.isSuccess && !usersQuery.isFetching;
  const savedName = savedNotice?.kind === 'saved' ? savedNotice.name : null;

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
              ? t('users:users.notices.savedSessionFailed', { name: savedName })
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
              onClick={handleRetryList}
            >
              {t('users:users.actions.retryReload')}
            </Button>
          }
        >
          <span style={WRAPPABLE_NOTICE_STYLE}>
            {savedName !== null
              ? t('users:users.notices.savedReloadFailed', { name: savedName })
              : t('users:users.notices.savedReloadFailedGeneric')}
          </span>
        </AdminAlert>
      );
    }
    if (savedNotice !== null && !blockingSessionSync) {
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
              onClick={() => setSavedNotice(null)}
            >
              <IconX size={16} aria-hidden="true" />
            </ActionIcon>
          }
        >
          <span style={WRAPPABLE_NOTICE_STYLE}>
            {t(`users:users.notices.${savedNotice.kind}`, { name: savedNotice.name })}
          </span>
        </AdminAlert>
      );
    }
    return null;
  };

  return (
    <Stack gap="lg">
      <Group justify="flex-end" wrap="wrap" gap="xs">
        <ListPreferences
          state={prefs}
          options={columnOptions}
          filters={{
            ...(filters.locked !== null ? { locked: filters.locked } : {}),
            ...(filters.role !== null ? { role: filters.role } : {}),
          }}
          onReset={clearFilters}
        />
        {canManageRoles ? (
          <Button
            type="button"
            className="vpm-touch-control"
            disabled={actionsLocked}
            leftSection={<IconPlus size={16} aria-hidden="true" />}
            onClick={() => openModal({ kind: 'create' })}
          >
            {t('users:users.actions.create')}
          </Button>
        ) : null}
      </Group>

      {renderNotice()}
      {detailError !== null ? (
        <AdminAlert variant="danger">{translateApiError(t, detailError)}</AdminAlert>
      ) : null}

      <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
        <Stack gap="md">
          <form onSubmit={handleSearch}>
            <Group align="flex-end" wrap="wrap" gap="sm">
              <TextInput
                label={t('users:users.filters.search')}
                placeholder={t('users:users.filters.searchPlaceholder')}
                value={searchDraft}
                maxLength={200}
                style={{ flex: '1 1 260px', minWidth: 0 }}
                classNames={{ input: 'vpm-touch-input' }}
                styles={INPUT_STYLES}
                onChange={(event) => setSearchDraft(event.currentTarget.value)}
              />
              <Button
                type="submit"
                variant="default"
                className="vpm-touch-control"
                leftSection={<IconSearch size={16} aria-hidden="true" />}
              >
                {t('users:users.filters.apply')}
              </Button>
            </Group>
          </form>

          <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="md">
            <Stack gap="xs">
              <Select
                label={t('users:users.filters.role')}
                description={
                  !canManageRoles
                    ? missingPermissionText(t, 'role.manage')
                    : rolesSource.isPending
                      ? t('users:users.form.sourceLoading')
                      : undefined
                }
                data={roleOptions}
                value={roleValue}
                allowDeselect={false}
                disabled={!canManageRoles || !rolesSource.isReady}
                classNames={SELECT_CLASS_NAMES}
                styles={INPUT_STYLES}
                onChange={(value) => changeFilters({ role: value === ALL ? null : value })}
              />
              {rolesSource.isFailed ? (
                <SourceError testId="filter-error-roles" onRetry={rolesSource.retry}>
                  {t('users:users.filters.sourceError')}
                </SourceError>
              ) : null}
            </Stack>
            <Stack gap="xs">
              <Select
                label={t('users:users.filters.station')}
                description={
                  stationsSource.isPending ? t('users:users.form.sourceLoading') : undefined
                }
                data={stationOptions}
                value={stationValue}
                allowDeselect={false}
                searchable={(stations?.length ?? 0) > 8}
                disabled={!stationsSource.isReady}
                classNames={SELECT_CLASS_NAMES}
                styles={INPUT_STYLES}
                onChange={(value) =>
                  changeFilters({
                    stationId: value === null || value === ALL ? null : Number(value),
                  })
                }
              />
              {stationsSource.isFailed ? (
                <SourceError testId="filter-error-stations" onRetry={stationsSource.retry}>
                  {t('users:users.filters.sourceError')}
                </SourceError>
              ) : null}
            </Stack>
            <Select
              label={t('users:users.filters.locked')}
              data={[
                { value: ALL, label: t('users:users.filters.lockedAll') },
                { value: 'true', label: t('users:users.status.locked') },
                { value: 'false', label: t('users:users.status.active') },
              ]}
              value={filters.locked === null ? ALL : String(filters.locked)}
              allowDeselect={false}
              classNames={SELECT_CLASS_NAMES}
              styles={INPUT_STYLES}
              onChange={(value) =>
                changeFilters({ locked: value === null || value === ALL ? null : value === 'true' })
              }
            />
          </SimpleGrid>

          {!isListDenied && usersQuery.isSuccess && !blockingSessionSync ? (
            <Text size="sm" c={tokens.colors.muted} data-testid="users-total">
              {t('users:users.summaryCount', { count: usersQuery.data.total })}
            </Text>
          ) : null}
        </Stack>
      </Card>

      {syncState.phase === 'session_refresh_failed' ? null : (
        <ListStates
          isLoading={blockingSessionSync || (!isListDenied && usersQuery.isPending)}
          error={blockingSessionSync ? null : listError}
          onRetry={handleRetryList}
          isEmpty={users.length === 0}
          emptyMessage={hasFilters ? t('users:users.empty.noMatches') : t('users:users.empty.none')}
          hasFilters={hasFilters}
          onClearFilters={clearFilters}
        >
          <Stack gap="md">
            <ResponsiveRecords
              records={users}
              getKey={(user) => user.id}
              getTestId={(user) => `user-row-${user.id}`}
              columns={columns}
              actions={rowActions}
              actionsHeader={t('users:users.columns.actions')}
              minTableWidth={960}
            />
            {totalPages > 1 ? (
              <Group justify={isDesktop ? 'flex-end' : 'center'}>
                <Pagination
                  total={totalPages}
                  value={page}
                  siblings={isDesktop ? 1 : 0}
                  classNames={{ control: 'vpm-touch-control' }}
                  getControlProps={(control) => ({
                    'aria-label': t(`users:pagination.${control}`),
                  })}
                  getItemProps={(item) => ({
                    'aria-label': t('users:pagination.page', { page: item }),
                  })}
                  onChange={setPage}
                />
              </Group>
            ) : null}
          </Stack>
        </ListStates>
      )}

      {modal !== null ? (
        <UserFormModal
          key={modal.openSeq}
          target={modal}
          settledUser={settledUser}
          hasConflict={conflictSeq === modal.openSeq}
          sources={{ roles: rolesSource, stations: stationsSource, teams: teamsSource }}
          baseStatus={baseStatus}
          sourcesEnabled={sourcesEnabled}
          isSubmitting={isSaving}
          submitError={submitError}
          onRetryBase={() => void detailQuery.refetch()}
          onLatestLoaded={handleLatestLoaded}
          onClose={closeModal}
          onSubmit={(payload) => void handleSubmit(payload)}
        />
      ) : null}

      {resetTarget !== null ? (
        <ResetPasswordModal
          key={resetTarget.openSeq}
          target={resetTarget}
          isSubmitting={isSaving}
          submitError={submitError}
          onClose={closeReset}
          onConfirm={() => void handleReset(resetTarget)}
        />
      ) : null}

      {secret !== null && secretIsCurrent ? (
        <TempPasswordDialog
          username={secret.username}
          password={secret.password}
          onClose={() => setSecret(null)}
        />
      ) : null}
    </Stack>
  );
}
