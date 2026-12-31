import { Badge, Button, Group, Stack, Text, Title } from '@mantine/core';
import { IconCalendarOff, IconClockEdit, IconPlus } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import type { StationDto, WorkCalendarDto } from '@vpm/shared';
import { useEffect, useInsertionEffect, useMemo, useRef, useState } from 'react';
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
import { customersKeys, useGetCustomer } from '../../queries/customers';
import { orgKeys, useListStations } from '../../queries/org';
import { useListPreferences } from '../../queries/preferences';
import { readSettledQuery } from '../../queries/settled-query';
import { slaKeys, useCalendarMutations, useListCalendars } from '../../queries/sla';
import { useSession } from '../../session/useSession';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery, type SourceState } from '../users/useDeniedQuery';
import { useSettledQuery } from '../users/useSettledQuery';
import { calendarScope, isPendingEffective, scopeKey } from './calendar-form';
import {
  CalendarFormModal,
  type BaseStatus,
  type CalendarFormSubmitPayload,
} from './CalendarFormModal';
import { HolidaysModal, type HolidaysSubmitPayload } from './HolidaysModal';
import {
  CALENDAR_COLUMNS,
  formatSlaDateTime,
  readyData,
  SLA_02_ALLOWED_COLUMNS,
  SLA_02_ALLOWED_FILTERS,
  type CalendarColumn,
} from './sla-helpers';
import { useReturnFocus } from './useReturnFocus';

type ModalKind = 'create' | 'hours' | 'holidays';

interface CalendarModal {
  kind: ModalKind;
  openSeq: number;
  scope: number;
  /** Danh tính của lịch là phạm vi, vì mỗi lần ghi tạo `id` mới. null khi tạo lịch. */
  calendarKey: string | null;
  submitError: unknown;
  staleSeq: number;
}

interface SavedNotice {
  kind: ModalKind;
  scope: number;
}

/** Lịch của phạm vi `key`, chỉ khi người dùng còn được sửa. */
function findEditable(
  calendars: readonly WorkCalendarDto[] | undefined,
  key: string | null | undefined,
): WorkCalendarDto | undefined {
  return calendars?.find((item) => scopeKey(item) === key && item.can_edit);
}

/** Máy chủ từ chối vì quyền, phạm vi hoặc bản ghi không còn, nên danh sách đang hiện đã cũ. */
function isRefusedWrite(error: unknown): boolean {
  return error instanceof ApiRequestError && (error.status === 403 || error.status === 404);
}

/** Tên khách hàng của một dòng. Lỗi hay thiếu quyền chỉ ảnh hưởng đúng ô này. */
function CustomerNameText({ customerId }: { customerId: number }) {
  const { t } = useTranslation('sla');
  const { me, can } = useSession();
  const canView = can('customer.view');
  const denied = useDeniedQuery(customersKeys.getCustomer(me?.id ?? null, customerId));
  const isDenied = denied.deniedError !== null;
  const query = useGetCustomer(customerId, canView && !isDenied);

  if (!canView) {
    return t('sla:calendars.customerNameNeedsPermission');
  }
  if (isDenied || query.isError) {
    return t('sla:calendars.nameLoadError');
  }
  return query.data?.name ?? t('sla:calendars.nameLoading');
}

function StationNameText({
  stationId,
  stations,
  canEdit,
}: {
  stationId: number;
  stations: SourceState<StationDto[]>;
  canEdit: boolean;
}) {
  const { t } = useTranslation('sla');
  const name = stations.data?.find((station) => station.id === stationId)?.name;
  if (name !== undefined) {
    return name;
  }
  if (stations.isReady) {
    return t(canEdit ? 'sla:calendars.stationOutOfScope' : 'sla:calendars.parentStation');
  }
  return t(stations.isFailed ? 'sla:calendars.nameLoadError' : 'sla:calendars.nameLoading');
}

export function CalendarsPage() {
  const { t } = useTranslation(['sla', 'preferences', 'common', 'errors']);
  const queryClient = useQueryClient();
  const { me, can } = useSession();
  const canViewCustomers = can('customer.view');
  const hasAllStations = me?.stations.all === true;
  const hasNoStation = me !== null && !hasAllStations && me.stations.ids.length === 0;
  const { ready: sessionReady, userId } = useSessionReady({ permission: 'sla.manage' });

  const mutations = useCalendarMutations();
  const { syncState, acknowledgeReload, scopeGenAtRender } = mutations;

  const [modal, setModal] = useState<CalendarModal | null>(null);
  const [savedNotice, setSavedNotice] = useState<SavedNotice | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const submittingRef = useRef(false);
  const openSeqRef = useRef(0);
  const activeModalRef = useRef<CalendarModal | null>(null);
  // Hộp đóng hoặc màn bị gỡ thì ref về null, nên mọi callback cũ đều hết tác dụng.
  useInsertionEffect(() => {
    activeModalRef.current = modal;
    return () => {
      activeModalRef.current = null;
    };
  }, [modal]);

  const headingRef = useRef<HTMLHeadingElement>(null);
  useReturnFocus(modal?.openSeq ?? null, headingRef);

  const prefs = useListPreferences({
    screenCode: 'SLA-02',
    tableKey: 'calendars',
    allowedColumns: SLA_02_ALLOWED_COLUMNS,
    allowedFilters: SLA_02_ALLOWED_FILTERS,
    sourcesReady: true,
  });

  const listKey = slaKeys.listCalendars(userId);
  const listDenied = useDeniedQuery(listKey);
  const isListDenied = listDenied.deniedError !== null;
  const calendarsQuery = useListCalendars(sessionReady && !isListDenied);
  const settledList = useSettledQuery<WorkCalendarDto[]>(listKey);

  const stationsDenied = useDeniedQuery(orgKeys.listStations(userId));
  const stations = toSourceState(
    useListStations(sessionReady && stationsDenied.deniedError === null),
    stationsDenied,
  );

  // Đổi phạm vi hoặc nguồn bị từ chối thì đóng mọi hộp, bỏ nháp.
  if (modal !== null && (modal.scope !== scopeGenAtRender || isListDenied)) {
    setModal(null);
  }
  if (savedNotice !== null && isListDenied) {
    setSavedNotice(null);
  }

  const isListFreshAfterWrite =
    syncState.phase === 'awaiting_reload' &&
    settledList !== undefined &&
    calendarsQuery.dataUpdatedAt > syncState.writeCompletedAt;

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
    !calendarsQuery.isSuccess;

  const calendars = useMemo(
    () => (isListDenied ? [] : (calendarsQuery.data ?? [])),
    [isListDenied, calendarsQuery.data],
  );

  // Chỉ bản đã tải xong, không đang tải lại và chưa bị đánh dấu cũ.
  const readyList = readyData(calendarsQuery, settledList);
  const settledCalendar = findEditable(readyList, modal?.calendarKey);
  const isBaseGone =
    modal !== null &&
    modal.kind !== 'create' &&
    readyList !== undefined &&
    settledCalendar === undefined;
  // Tạo lịch cũng cần danh sách đã tải xong và còn mới, chỉ khác là không tìm theo phạm vi.
  const isBaseReady =
    modal?.kind === 'create' ? readyList !== undefined : settledCalendar !== undefined;
  const baseStatus: BaseStatus = isBaseReady
    ? 'ready'
    : !sessionReady || calendarsQuery.isFetching
      ? 'loading'
      : 'unavailable';

  const scopeName = (calendar: WorkCalendarDto) =>
    t(`sla:calendars.scopes.${calendarScope(calendar)}`);

  const dash = t('sla:emptyValue');
  const renderHours = (start: string | null, end: string | null) =>
    start === null || end === null
      ? t('sla:calendars.dayOff')
      : t('sla:calendars.hoursRange', { start, end });
  const renderCustomer = (calendar: WorkCalendarDto) =>
    calendar.customer_id === null ? dash : <CustomerNameText customerId={calendar.customer_id} />;
  const renderStation = (calendar: WorkCalendarDto) =>
    calendar.station_id === null ? (
      dash
    ) : (
      <StationNameText
        stationId={calendar.station_id}
        stations={stations}
        canEdit={calendar.can_edit}
      />
    );

  const optionalColumns: Record<CalendarColumn, ResponsiveRecordColumn<WorkCalendarDto>['render']> =
    {
      customer: renderCustomer,
      station: renderStation,
      weekday: (item) => renderHours(item.weekday_start, item.weekday_end),
      saturday: (item) => renderHours(item.saturday_start, item.saturday_end),
      sunday: (item) => renderHours(item.sunday_start, item.sunday_end),
      holidays: (item) => item.holidays.length,
      effective_from: (item) => (
        <>
          {t('sla:calendars.effectiveSince', {
            time: formatSlaDateTime(item.effective_from, dash),
          })}
          {isPendingEffective(item, new Date()) ? (
            <>
              {' '}
              <Badge
                component="span"
                variant="light"
                radius="xl"
                styles={{
                  root: {
                    backgroundColor: tokens.colors['warning-soft'],
                    color: tokens.colors.warning,
                    textTransform: 'none',
                  },
                }}
              >
                {t('sla:calendars.pendingBadge')}
              </Badge>
              <Text component="span" size="xs" c={tokens.colors.muted} display="block">
                {t('sla:calendars.pendingNote')}
              </Text>
            </>
          ) : null}
        </>
      ),
      version: (item) => item.version,
    };

  const columns: ResponsiveRecordColumn<WorkCalendarDto>[] = [
    {
      key: 'scope',
      header: t('sla:calendars.columns.scope'),
      mobile: 'title',
      render: scopeName,
    },
    ...CALENDAR_COLUMNS.filter((column) => prefs.columns.includes(column)).map((column) => ({
      key: column,
      header: t(`sla:calendars.columns.${column}`),
      mobile: 'meta' as const,
      render: optionalColumns[column],
    })),
  ];
  const columnOptions = CALENDAR_COLUMNS.map((column) => ({
    value: column,
    label: t(`sla:calendars.columns.${column}`),
  }));

  const openModal = (kind: ModalKind, calendar: WorkCalendarDto | null) => {
    if (actionsLocked) {
      return;
    }
    // Nút của lần dựng trước vẫn bấm được khi cache vừa báo mất quyền sửa. Danh sách đang tải lại
    // thì vẫn mở được, hộp tự chờ bản mới.
    if (calendar !== null) {
      const key = scopeKey(calendar);
      const current = queryClient
        .getQueryData<WorkCalendarDto[]>(listKey)
        ?.find((item) => scopeKey(item) === key);
      if (current?.can_edit === false) {
        return;
      }
    }
    openSeqRef.current += 1;
    setSavedNotice(null);
    setModal({
      kind,
      openSeq: openSeqRef.current,
      scope: scopeGenAtRender,
      calendarKey: calendar === null ? null : scopeKey(calendar),
      submitError: null,
      staleSeq: 0,
    });
  };

  const isActiveModal = (openSeq: number) => activeModalRef.current?.openSeq === openSeq;
  const isScopeCurrent = () => mutations.deps.getScopeGeneration() === scopeGenAtRender;

  const closeModal = (openSeq: number) => {
    if (!submittingRef.current && isActiveModal(openSeq)) {
      setModal(null);
    }
  };

  const patchModal = (openSeq: number, patch: (prev: CalendarModal) => Partial<CalendarModal>) =>
    setModal((prev) => (prev?.openSeq === openSeq ? { ...prev, ...patch(prev) } : prev));

  const handleRetryList = () => {
    if (isListDenied) {
      listDenied.retry();
      return;
    }
    void calendarsQuery.refetch();
  };

  /** Nút Tải lại trong hộp: callback của lượt mở trước hay phạm vi cũ không phát GET. */
  const retryBase = (openSeq: number) => {
    if (isActiveModal(openSeq) && isScopeCurrent()) {
      handleRetryList();
    }
  };

  /** Lượt mở còn hiệu lực. Phạm vi đổi mà màn chưa dựng lại thì đóng hộp ngay, như hàm gửi. */
  const checkLiveModal = (openSeq: number): boolean => {
    if (!isActiveModal(openSeq)) {
      return false;
    }
    if (!isScopeCurrent()) {
      setModal(null);
      return false;
    }
    return true;
  };

  /**
   * null khi lịch không còn hoặc không còn được sửa, undefined khi lượt mở đã hết hiệu lực,
   * ném lỗi khi GET lỗi.
   */
  const loadLatest = async ({
    openSeq,
    calendarKey,
  }: CalendarModal): Promise<WorkCalendarDto | null | undefined> => {
    if (!checkLiveModal(openSeq)) {
      return undefined;
    }
    // Không chờ giữa hai lệnh: GET mới phải chụp trạng thái đã đánh dấu cũ để khi bị hủy
    // thì cache trở về trạng thái đó, không về bản trước 409.
    void queryClient.invalidateQueries({ queryKey: listKey, exact: true, refetchType: 'none' });
    await calendarsQuery.refetch();
    // Trong lúc chờ, hộp có thể đã đóng, mở lượt khác hay đổi phạm vi.
    if (!checkLiveModal(openSeq)) {
      return undefined;
    }
    const latestList = readSettledQuery<WorkCalendarDto[]>(queryClient, listKey);
    if (latestList === undefined) {
      throw new Error('RELOAD_FAILED');
    }
    return findEditable(latestList, calendarKey) ?? null;
  };

  /** Đọc thẳng cache. Danh sách đang tải, lỗi hay bị đánh dấu cũ thì chưa kết luận là mất. */
  const checkBaseGone = ({ calendarKey }: CalendarModal): boolean => {
    const liveList = readSettledQuery<WorkCalendarDto[]>(queryClient, listKey);
    return (
      calendarKey !== null &&
      liveList !== undefined &&
      findEditable(liveList, calendarKey) === undefined
    );
  };

  const runWrite = (payload: CalendarFormSubmitPayload | HolidaysSubmitPayload) => {
    const expectedScope = scopeGenAtRender;
    switch (payload.kind) {
      case 'create':
        return mutations.create({ input: payload.input, expectedScope });
      case 'hours':
        return mutations.update({ id: payload.id, input: payload.input, expectedScope });
      case 'holidays':
        return mutations.updateHolidays({ input: payload.input, expectedScope });
    }
  };

  const handleSubmit = async (payload: CalendarFormSubmitPayload | HolidaysSubmitPayload) => {
    const { openSeq } = payload;
    const calendarKey = activeModalRef.current?.calendarKey ?? null;
    if (
      submittingRef.current ||
      !isActiveModal(openSeq) ||
      mutations.deps.getScopeGeneration() !== scopeGenAtRender
    ) {
      return;
    }
    // Đọc thẳng cache vì hộp chỉ khóa hoặc đóng ở lần dựng sau. Danh sách bị từ chối, bị đánh
    // dấu cũ, đang tải hay vừa lỗi thì không ghi, cả tạo lẫn sửa.
    const liveList = readSettledQuery<WorkCalendarDto[]>(queryClient, listKey);
    if (
      liveList === undefined ||
      (calendarKey !== null && findEditable(liveList, calendarKey) === undefined)
    ) {
      return;
    }

    submittingRef.current = true;
    setIsSaving(true);
    patchModal(openSeq, () => ({ submitError: null }));
    try {
      const result = await runWrite(payload);
      const isStale =
        payload.kind !== 'create' && result.status === 'error' && isStaleVersionError(result.error);
      const isRefused = result.status === 'error' && isRefusedWrite(result.error);
      // Thế hệ đã đổi thì khóa này có thể đã dựng lại cho phạm vi mới: không đụng vào cache.
      // Chỉ màn hay lượt đổi thì vẫn đánh dấu, vì bản trên máy chủ đã đổi thật.
      if ((isStale || isRefused) && isScopeCurrent()) {
        // GET nền phát trước lỗi này về sau sẽ xóa dấu cũ. Hủy nó trước, vì hủy đưa cache về trạng
        // thái lúc GET bắt đầu, rồi mới đánh dấu cũ. Vẫn giữ khóa gửi trong lúc chờ.
        await queryClient.cancelQueries({ queryKey: listKey, exact: true });
        if (isScopeCurrent()) {
          // Bị từ chối thì tải lại ngay, không chờ GET xong mới báo lỗi. Còn 409 thì để người dùng
          // tải, trừ khi chưa có dữ liệu: GET vừa bị hủy phải phát lại, không thì kẹt ở đang tải.
          void queryClient.invalidateQueries({
            queryKey: listKey,
            exact: true,
            refetchType:
              isRefused || queryClient.getQueryData(listKey) === undefined ? 'active' : 'none',
          });
        }
      }
      // Phạm vi đã đổi nhưng màn chưa kịp dựng lại: đóng hộp, không báo kết quả của phạm vi cũ.
      if (!checkLiveModal(openSeq)) {
        return;
      }
      if (result.status === 'succeeded') {
        setModal(null);
        setSavedNotice({ kind: payload.kind, scope: scopeGenAtRender });
      } else if (result.status === 'error') {
        const { error } = result;
        patchModal(openSeq, (prev) =>
          isStale ? { staleSeq: prev.staleSeq + 1 } : { submitError: error },
        );
      }
    } finally {
      submittingRef.current = false;
      setIsSaving(false);
    }
  };

  const indexOf = (calendar: WorkCalendarDto) => calendars.indexOf(calendar) + 1;
  const rowActions: ResponsiveRecordAction<WorkCalendarDto>[] = [
    {
      key: 'hours',
      label: t('sla:calendars.actions.editHours'),
      ariaLabel: (item) =>
        t('sla:calendars.actions.editHoursOf', { index: indexOf(item), scope: scopeName(item) }),
      icon: <IconClockEdit size={14} aria-hidden="true" />,
      disabled: () => actionsLocked,
      hidden: (item) => !item.can_edit,
      onClick: (item) => openModal('hours', item),
    },
    {
      key: 'holidays',
      label: t('sla:calendars.actions.editHolidays'),
      ariaLabel: (item) =>
        t('sla:calendars.actions.editHolidaysOf', { index: indexOf(item), scope: scopeName(item) }),
      icon: <IconCalendarOff size={14} aria-hidden="true" />,
      disabled: () => actionsLocked,
      hidden: (item) => !item.can_edit,
      onClick: (item) => openModal('holidays', item),
    },
  ];

  const isLoadFailed = calendarsQuery.isError && !isListDenied;
  // GET đã xong nhưng chưa mới hơn mốc ghi: không tự thoát được, phải cho tải lại.
  const isListIdle = calendarsQuery.isSuccess && !calendarsQuery.isFetching;
  const showAwaitingReload = awaitingFreshList && (isLoadFailed || isListIdle);

  const editingCalendar = calendars.find((item) => scopeKey(item) === modal?.calendarKey);
  const scopeSummary =
    editingCalendar !== undefined ? (
      <Text size="sm" data-testid="sla-calendar-editing" style={{ overflowWrap: 'anywhere' }}>
        {t('sla:calendars.form.editingScope')} {scopeName(editingCalendar)}
        {editingCalendar.customer_id !== null ? <> · {renderCustomer(editingCalendar)}</> : null}
        {editingCalendar.station_id !== null ? <> · {renderStation(editingCalendar)}</> : null}
      </Text>
    ) : null;

  return (
    <Stack gap="md">
      <Group justify="space-between" align="center" wrap="wrap" gap="sm">
        <Stack gap={4}>
          <Title order={1} ref={headingRef} tabIndex={-1}>
            {t('sla:calendars.title')}
          </Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('sla:calendars.subtitle')}
          </Text>
          {calendarsQuery.isSuccess && !isListDenied ? (
            <Text size="sm" c={tokens.colors.muted} data-testid="sla-calendars-count">
              {t('sla:calendars.summaryCount', { count: calendars.length })}
            </Text>
          ) : null}
        </Stack>
        <Group gap="sm" wrap="wrap">
          <ListPreferences state={prefs} options={columnOptions} filters={{}} onReset={() => {}} />
          {hasNoStation ? null : (
            <Button
              type="button"
              leftSection={<IconPlus size={16} aria-hidden="true" />}
              className="vpm-touch-control"
              disabled={actionsLocked}
              data-testid="sla-calendar-create-btn"
              onClick={() => openModal('create', null)}
            >
              {t('sla:calendars.actions.create')}
            </Button>
          )}
        </Group>
      </Group>

      <Text size="sm">{t('sla:calendars.priorityNote')}</Text>

      {savedNotice !== null && savedNotice.scope === scopeGenAtRender ? (
        <div data-testid="sla-calendars-saved-notice">
          <AdminAlert variant="success">
            {t(`sla:calendars.notices.${savedNotice.kind}`)}
          </AdminAlert>
        </div>
      ) : null}

      {showAwaitingReload ? (
        <div data-testid="sla-calendars-awaiting-reload">
          <AdminAlert
            variant="warning"
            action={
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                data-testid="sla-calendars-retry-reload"
                onClick={() => void calendarsQuery.refetch()}
              >
                {t('sla:calendars.reloadList')}
              </Button>
            }
          >
            {t('sla:calendars.awaitingReload')}
          </AdminAlert>
        </div>
      ) : null}

      <ListStates
        isLoading={!isListDenied && calendarsQuery.isPending}
        error={listDenied.deniedError ?? (awaitingFreshList ? null : calendarsQuery.error)}
        onRetry={handleRetryList}
        isEmpty={calendars.length === 0}
        emptyMessage={t('sla:calendars.empty')}
        hasFilters={false}
        loadingRows={4}
      >
        <ResponsiveRecords
          records={calendars}
          getKey={scopeKey}
          getTestId={(item) => `sla-calendar-row-${scopeKey(item)}`}
          columns={columns}
          actions={rowActions}
          actionsHeader={t('sla:calendars.columns.actions')}
          minTableWidth={1100}
        />
      </ListStates>

      {modal?.kind === 'holidays' ? (
        <HolidaysModal
          key={modal.openSeq}
          openSeq={modal.openSeq}
          settledCalendar={settledCalendar}
          baseStatus={baseStatus}
          isBaseGone={isBaseGone}
          scopeSummary={scopeSummary}
          isSubmitting={isSaving}
          submitError={modal.submitError}
          staleDetectedSeq={modal.staleSeq}
          onCheckLive={() => checkLiveModal(modal.openSeq)}
          onCheckBaseGone={() => checkBaseGone(modal)}
          onLoadLatest={() => loadLatest(modal)}
          onRetryBase={() => retryBase(modal.openSeq)}
          onClose={() => closeModal(modal.openSeq)}
          onSubmit={(payload) => void handleSubmit(payload)}
        />
      ) : null}
      {modal?.kind === 'create' || modal?.kind === 'hours' ? (
        <CalendarFormModal
          key={modal.openSeq}
          kind={modal.kind}
          openSeq={modal.openSeq}
          settledCalendar={settledCalendar}
          baseStatus={baseStatus}
          isBaseGone={isBaseGone}
          scopeSummary={scopeSummary}
          canViewCustomers={canViewCustomers}
          canCreateWithoutStation={hasAllStations}
          sourcesEnabled={sessionReady && canViewCustomers}
          stations={stations}
          isSubmitting={isSaving}
          submitError={modal.submitError}
          staleDetectedSeq={modal.staleSeq}
          onCheckLive={() => checkLiveModal(modal.openSeq)}
          onCheckBaseGone={() => checkBaseGone(modal)}
          onLoadLatest={() => loadLatest(modal)}
          onRetryBase={() => retryBase(modal.openSeq)}
          onClose={() => closeModal(modal.openSeq)}
          onSubmit={(payload) => void handleSubmit(payload)}
        />
      ) : null}
    </Stack>
  );
}
