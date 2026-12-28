import {
  Button,
  Card,
  Checkbox,
  Radio,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { ApiRequestError, type CreateCalendarBody, type UpdateCalendarBody } from '@vpm/api-client';
import type { StationDto, WorkCalendarDto } from '@vpm/shared';
import { useInsertionEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { LoadingState } from '../../components/LoadingState';
import { mapApiErrorToForm, type MappedFormErrors } from '../../i18n/form-errors';
import { tokens } from '../../theme/tokens.gen';
import { CustomerField } from '../users/CustomerField';
import { SourceError } from '../users/SourceError';
import type { SourceState } from '../users/useDeniedQuery';
import {
  buildCalendarCreate,
  buildCalendarUpdate,
  carryEffectiveChoice,
  defaultEffectiveChoice,
  draftFromHours,
  expireKeep,
  isKeepExpired,
  mergeHoursDraft,
  type CreateScope,
  type EffectiveChoice,
  type HoursDraft,
} from './calendar-form';
import { CHOICE_STYLES, EffectiveFromField } from './EffectiveFromField';
import { missingPermissionText } from './sla-helpers';
import {
  isStalePhaseBlockingSave,
  StaleVersionPanel,
  useStaleFlow,
  type StaleResolutionChoice,
} from './StaleVersionPanel';
import { useReloadFocus } from './useReloadFocus';

const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

const CREATE_SCOPES = ['CUSTOMER_STATION', 'CUSTOMER', 'STATION'] as const;
const DAYS = ['weekday', 'saturday', 'sunday'] as const;
type Day = (typeof DAYS)[number];

const SERVER_FIELDS = [
  'customer_id',
  'station_id',
  'weekday_start',
  'weekday_end',
  'saturday_start',
  'saturday_end',
  'sunday_start',
  'sunday_end',
  'effective_from',
] as const;

const EMPTY_HOURS: HoursDraft = {
  weekday_start: '',
  weekday_end: '',
  saturdayOff: false,
  saturday_start: '',
  saturday_end: '',
  sundayOff: false,
  sunday_start: '',
  sunday_end: '',
};

export type BaseStatus = 'ready' | 'loading' | 'unavailable';

export type CalendarFormSubmitPayload =
  | { kind: 'create'; openSeq: number; input: CreateCalendarBody }
  | { kind: 'hours'; openSeq: number; id: number; input: UpdateCalendarBody };

export interface CalendarFormModalProps {
  kind: 'create' | 'hours';
  openSeq: number;
  /** Bản đã tải xong và còn mới của lịch đang sửa. Hộp chỉ dùng một lần để chốt bản gốc. */
  settledCalendar: WorkCalendarDto | undefined;
  baseStatus: BaseStatus;
  /** Danh sách mới nhất không còn lịch đang sửa, hoặc còn mà không được sửa nữa. */
  isBaseGone: boolean;
  /** Phạm vi của lịch đang sửa, để người dùng biết mình đang mở lịch nào. */
  scopeSummary: ReactNode;
  canViewCustomers: boolean;
  /** Lịch không gắn trạm chỉ dành cho người có tất cả trạm. */
  canCreateWithoutStation: boolean;
  sourcesEnabled: boolean;
  stations: SourceState<StationDto[]>;
  isSubmitting: boolean;
  submitError: unknown;
  staleDetectedSeq: number;
  /** Lượt mở còn hiệu lực. Phạm vi đã đổi thì màn đóng hộp ngay trong lần gọi này. */
  onCheckLive: () => boolean;
  onLoadLatest: () => Promise<WorkCalendarDto | null | undefined>;
  onRetryBase: () => void;
  onClose: () => void;
  onSubmit: (payload: CalendarFormSubmitPayload) => void;
}

interface CalendarFormState {
  scope: CreateScope;
  hours: HoursDraft;
  choice: EffectiveChoice;
  choiceReset: boolean;
  /** null khi tạo lịch mới. */
  base: WorkCalendarDto | null;
  /** Giờ tôi đã nhập trước lần ghép gần nhất, để chọn "Giữ của tôi". */
  mine: HoursDraft;
}

function copyDay(draft: HoursDraft, source: HoursDraft, day: Day): HoursDraft {
  if (day === 'weekday') {
    return { ...draft, weekday_start: source.weekday_start, weekday_end: source.weekday_end };
  }
  if (day === 'saturday') {
    return {
      ...draft,
      saturdayOff: source.saturdayOff,
      saturday_start: source.saturday_start,
      saturday_end: source.saturday_end,
    };
  }
  return {
    ...draft,
    sundayOff: source.sundayOff,
    sunday_start: source.sunday_start,
    sunday_end: source.sunday_end,
  };
}

function initialForm(
  base: WorkCalendarDto | null,
  canViewCustomers: boolean,
  now: Date,
): CalendarFormState {
  const hours = base === null ? EMPTY_HOURS : draftFromHours(base);
  return {
    scope: {
      scope: canViewCustomers ? 'CUSTOMER_STATION' : 'STATION',
      customer_id: null,
      station_id: null,
    },
    hours,
    choice: defaultEffectiveChoice(base, now),
    choiceReset: false,
    base,
    mine: hours,
  };
}

export function CalendarFormModal({
  kind,
  openSeq,
  settledCalendar,
  baseStatus,
  isBaseGone,
  scopeSummary,
  canViewCustomers,
  canCreateWithoutStation,
  sourcesEnabled,
  stations,
  isSubmitting,
  submitError,
  staleDetectedSeq,
  onCheckLive,
  onLoadLatest,
  onRetryBase,
  onClose,
  onSubmit,
}: CalendarFormModalProps) {
  const { t } = useTranslation(['sla', 'common', 'errors']);
  const isEdit = kind === 'hours';

  const [form, setForm] = useState<CalendarFormState | null>(() =>
    isEdit ? null : initialForm(null, canViewCustomers, new Date()),
  );
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({});
  const [dismissedError, setDismissedError] = useState<unknown>(null);
  const flow = useStaleFlow<WorkCalendarDto>(staleDetectedSeq, onLoadLatest, onCheckLive);

  // Ghép và Bỏ giữ từ lần dựng trước cũng phải thấy lịch vừa mất.
  const isBaseGoneRef = useRef(isBaseGone);
  useInsertionEffect(() => {
    isBaseGoneRef.current = isBaseGone;
  }, [isBaseGone]);
  const isLoadedBaseGone = flow.phase?.kind === 'loaded' && isBaseGone;

  /** Theo nháp hiện hành, vì hàm gửi giữ từ trước có thể mang nháp cũ. */
  const expireKeepChoice = (now: Date) =>
    setForm((prev) => (prev === null ? prev : expireKeep(prev, now)));

  // Chốt bản gốc đúng một lần khi bản đã ổn định, tải nền về sau không đè nháp.
  if (form === null && baseStatus === 'ready' && settledCalendar !== undefined) {
    setForm(initialForm(settledCalendar, canViewCustomers, new Date()));
  }
  // Mốc hẹn tới trong lúc hộp đang mở thì "giữ" không còn nghĩa: về mặc định và báo.
  if (form !== null && isKeepExpired(form.choice, form.base, new Date())) {
    expireKeepChoice(new Date());
  }

  const staleBlocksSave = isStalePhaseBlockingSave(flow.phase);
  const readOnly = isSubmitting || staleBlocksSave;

  const serverErrors = useMemo<MappedFormErrors>(() => {
    if (submitError === null || submitError === undefined || submitError === dismissedError) {
      return { fieldErrors: {}, general: null };
    }
    if (
      submitError instanceof ApiRequestError &&
      submitError.status === 409 &&
      submitError.details?.['field'] === 'scope'
    ) {
      return { fieldErrors: { scope: t('sla:calendars.form.duplicateScope') }, general: null };
    }
    return mapApiErrorToForm(t, submitError, { fields: SERVER_FIELDS });
  }, [t, submitError, dismissedError]);

  const fieldError = (field: string): string | undefined => {
    const clientKey = clientErrors[field];
    return clientKey !== undefined ? t(`sla:${clientKey}`) : serverErrors.fieldErrors[field];
  };

  /** Mọi thao tác nhập đi qua đây: xóa lỗi của các ô vừa đổi rồi cập nhật nháp. */
  const edit = (
    fields: readonly string[],
    update: (prev: CalendarFormState) => CalendarFormState,
  ) => {
    setClientErrors((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([field]) => !fields.includes(field))),
    );
    setDismissedError(submitError);
    setForm((prev) => (prev === null ? prev : update(prev)));
  };

  const editScope = (patch: Partial<CreateScope>) =>
    edit(['customer_id', 'station_id'], (prev) => ({
      ...prev,
      scope: { ...prev.scope, ...patch },
    }));

  const editHours = (patch: Partial<HoursDraft>) => {
    flow.endChoices();
    edit(Object.keys(patch), (prev) => ({ ...prev, hours: { ...prev.hours, ...patch } }));
  };

  const unchanged = useMemo(() => {
    if (form === null || form.base === null) {
      return false;
    }
    const built = buildCalendarUpdate(form.hours, form.base, form.choice, new Date());
    return built.ok && !built.changed;
  }, [form]);

  const replaceBase = (keepMine: boolean) => {
    const { latest } = flow;
    if (
      form === null ||
      form.base === null ||
      latest === null ||
      isBaseGoneRef.current ||
      !flow.isCurrent()
    ) {
      return;
    }
    const now = new Date();
    const latestHours = draftFromHours(latest);
    const carried = carryEffectiveChoice(form.choice, form.base, latest, now);
    const { merged, conflicts } = keepMine
      ? mergeHoursDraft(form.hours, draftFromHours(form.base), latestHours)
      : { merged: latestHours, conflicts: [] };
    setForm({
      ...form,
      base: latest,
      hours: merged,
      mine: form.hours,
      choice: keepMine ? carried.choice : defaultEffectiveChoice(latest, now),
      choiceReset: carried.reset,
    });
    setClientErrors({});
    setDismissedError(submitError);
    flow.finishReplace(conflicts);
  };

  const handleResolve = (path: string, choice: StaleResolutionChoice) => {
    const { latest, phase } = flow;
    const day = DAYS.find((item) => item === path);
    // Lượt chọn đã kết thúc khi người dùng sửa tiếp sau khi chọn hết.
    const open = phase?.kind === 'resolving' && phase.closed !== true;
    if (latest === null || day === undefined || !open || !flow.isCurrent()) {
      return;
    }
    setForm((prev) =>
      prev === null
        ? prev
        : {
            ...prev,
            hours: copyDay(prev.hours, choice === 'mine' ? prev.mine : draftFromHours(latest), day),
          },
    );
    flow.choose(path, choice);
  };

  const handleSubmit = () => {
    if (form === null || !flow.isCurrent()) {
      return;
    }
    const now = new Date();
    // Mốc hẹn vừa tới mà hộp chưa dựng lại: không gửi thời điểm đã qua, về mặc định và báo.
    if (isKeepExpired(form.choice, form.base, now)) {
      expireKeepChoice(now);
      return;
    }
    if (form.base === null) {
      const built = buildCalendarCreate(form.scope, form.hours, form.choice, now);
      setClientErrors(built.ok ? {} : built.errors);
      if (built.ok) {
        onSubmit({ kind: 'create', openSeq, input: built.input });
      }
      return;
    }
    const built = buildCalendarUpdate(form.hours, form.base, form.choice, now);
    setClientErrors(built.ok ? {} : built.errors);
    if (built.ok) {
      onSubmit({ kind: 'hours', openSeq, id: form.base.id, input: built.input });
    }
  };

  const isReloading = baseStatus === 'loading';
  const retryButtonRef = useReloadFocus(isReloading);
  const renderReload = (message: string) => (
    <AdminAlert
      variant="warning"
      action={
        <Button
          ref={retryButtonRef}
          type="button"
          variant="default"
          className="vpm-touch-control"
          data-testid="sla-calendar-retry-base"
          loading={isReloading}
          disabled={isReloading}
          onClick={onRetryBase}
        >
          {t('common:retry')}
        </Button>
      }
    >
      {isReloading ? t('common:loading') : message}
    </AdminAlert>
  );

  const renderTime = (
    day: Day,
    edge: 'start' | 'end',
    hours: HoursDraft,
    disabled: boolean,
  ): ReactNode => {
    const field = `${day}_${edge}` as const;
    return (
      <TextInput
        type="time"
        label={t(`sla:calendars.form.${edge}`)}
        aria-label={t(`sla:calendars.form.${edge}Of`, { day: t(`sla:calendars.days.${day}`) })}
        value={hours[field]}
        disabled={disabled}
        readOnly={readOnly}
        error={disabled ? undefined : fieldError(field)}
        classNames={{ input: 'vpm-touch-input' }}
        styles={INPUT_STYLES}
        data-testid={`sla-calendar-${field}`}
        onChange={(event) => editHours({ [field]: event.currentTarget.value })}
      />
    );
  };

  const renderDay = (day: Day, hours: HoursDraft): ReactNode => {
    const offField = day === 'weekday' ? null : (`${day}Off` as const);
    const isOff = offField !== null && hours[offField];
    const dayName = t(`sla:calendars.days.${day}`);
    return (
      <Card
        key={day}
        style={{ backgroundColor: tokens.colors.background, borderColor: tokens.colors.border }}
      >
        <Stack gap="xs" style={{ minWidth: 0 }}>
          <Text size="sm" fw={tokens.typography['label-md'].fontWeight}>
            {dayName}
          </Text>
          {offField !== null ? (
            <Checkbox
              label={t('sla:calendars.form.dayOffOf', { day: dayName })}
              checked={isOff}
              disabled={readOnly}
              styles={CHOICE_STYLES}
              data-testid={`sla-calendar-${day}-off`}
              onChange={(event) => editHours({ [offField]: event.currentTarget.checked })}
            />
          ) : null}
          <SimpleGrid cols={2} spacing="sm">
            {renderTime(day, 'start', hours, isOff)}
            {renderTime(day, 'end', hours, isOff)}
          </SimpleGrid>
        </Stack>
      </Card>
    );
  };

  const renderScopeFields = (scope: CreateScope): ReactNode => (
    <Stack gap="md">
      <Radio.Group
        label={t('sla:calendars.form.scope')}
        description={canViewCustomers ? undefined : missingPermissionText(t, 'customer.view')}
        value={scope.scope}
        error={fieldError('scope')}
        data-testid="sla-calendar-scope"
        onChange={(value) => {
          const next = CREATE_SCOPES.find((item) => item === value);
          if (next !== undefined) {
            editScope({ scope: next });
          }
        }}
      >
        {CREATE_SCOPES.filter((item) => item !== 'CUSTOMER' || canCreateWithoutStation).map(
          (item) => (
            <Radio
              key={item}
              value={item}
              label={t(`sla:calendars.scopes.${item}`)}
              disabled={readOnly || (item !== 'STATION' && !canViewCustomers)}
              styles={CHOICE_STYLES}
              data-testid={`sla-calendar-scope-${item}`}
            />
          ),
        )}
      </Radio.Group>
      {scope.scope !== 'STATION' ? (
        <CustomerField
          value={scope.customer_id}
          onChange={(customerId) => editScope({ customer_id: customerId })}
          canView={canViewCustomers}
          sourcesEnabled={sourcesEnabled}
          disabled={readOnly}
          error={fieldError('customer_id') ?? null}
        />
      ) : null}
      {scope.scope !== 'CUSTOMER' ? (
        <Stack gap="xs">
          <Select
            label={t('sla:calendars.form.station')}
            placeholder={t('sla:calendars.form.stationPlaceholder')}
            description={stations.isPending ? t('sla:calendars.form.stationLoading') : undefined}
            withAsterisk
            searchable
            allowDeselect={false}
            data={(stations.data ?? []).map((item) => ({
              value: String(item.id),
              label: item.name,
            }))}
            value={scope.station_id === null ? null : String(scope.station_id)}
            disabled={readOnly || !stations.isReady}
            error={fieldError('station_id')}
            classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
            styles={INPUT_STYLES}
            data-testid="sla-calendar-station"
            onChange={(value) => editScope({ station_id: value === null ? null : Number(value) })}
          />
          {stations.isFailed ? (
            <SourceError testId="source-error-stations" onRetry={stations.retry}>
              {t('sla:calendars.form.stationLoadError')}
            </SourceError>
          ) : null}
        </Stack>
      ) : null}
    </Stack>
  );

  return (
    <FormModalShell
      opened
      title={t(isEdit ? 'sla:calendars.form.editTitle' : 'sla:calendars.form.createTitle')}
      isSubmitting={isSubmitting}
      submitLabel={t('sla:calendars.actions.save')}
      cancelLabel={t('sla:calendars.actions.cancel')}
      submitDisabled={baseStatus !== 'ready' || form === null || staleBlocksSave || unchanged}
      generalError={serverErrors.general}
      notice={
        form !== null && flow.phase !== null && !isLoadedBaseGone ? (
          <StaleVersionPanel
            phase={flow.phase}
            disabled={isSubmitting}
            onLoadLatest={() => void flow.loadLatest()}
            onMerge={() => replaceBase(true)}
            onDiscard={() => replaceBase(false)}
            onResolveConflict={handleResolve}
            formatPath={(path) => t(`sla:calendars.days.${path}`)}
            formatValue={(_path, value) => value ?? t('sla:calendars.dayOff')}
          />
        ) : null
      }
      size="lg"
      onClose={onClose}
      onSubmit={handleSubmit}
    >
      {form === null ? (
        baseStatus === 'loading' ? (
          <LoadingState rows={4} />
        ) : (
          renderReload(t('sla:calendars.form.baseUnavailable'))
        )
      ) : (
        <Stack gap="md">
          {baseStatus !== 'ready' &&
          (flow.phase === null || flow.phase.kind === 'resolving' || isLoadedBaseGone)
            ? renderReload(
                t(
                  isEdit
                    ? 'sla:calendars.form.baseUnavailable'
                    : 'sla:calendars.form.listUnavailable',
                ),
              )
            : null}
          {isEdit ? scopeSummary : renderScopeFields(form.scope)}
          {isEdit ? null : (
            <Text size="sm" c={tokens.colors.muted}>
              {t('sla:calendars.ownHolidaysNote')}
            </Text>
          )}
          {DAYS.map((day) => renderDay(day, form.hours))}
          <EffectiveFromField
            base={form.base}
            choice={form.choice}
            readOnly={readOnly}
            error={fieldError('effective_from')}
            wasReset={form.choiceReset}
            onChange={(choice) =>
              edit(['effective_from'], (prev) => ({ ...prev, choice, choiceReset: false }))
            }
          />
        </Stack>
      )}
    </FormModalShell>
  );
}
