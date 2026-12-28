import { Button, Card, Group, Select, Stack, Text, TextInput } from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import type { HolidayInput, UpdateHolidaysInput, WorkCalendarDto } from '@vpm/shared';
import {
  memo,
  useCallback,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { LoadingState } from '../../components/LoadingState';
import { extractFieldErrors, translateApiError } from '../../i18n/api-error';
import { tokens } from '../../theme/tokens.gen';
import {
  buildHolidaysUpdate,
  carryEffectiveChoice,
  defaultEffectiveChoice,
  expireKeep,
  formatYmd,
  isKeepExpired,
  MAX_HOLIDAYS,
  mergeHolidays,
  type EffectiveChoice,
  type HolidayRow,
} from './calendar-form';
import type { BaseStatus } from './CalendarFormModal';
import { EffectiveFromField } from './EffectiveFromField';
import {
  isStalePhaseBlockingSave,
  StaleVersionPanel,
  useStaleFlow,
  type StaleResolutionChoice,
} from './StaleVersionPanel';
import { useReloadFocus } from './useReloadFocus';

const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };
const ALL_YEARS = 'ALL';
const ROW_ERROR_RE = /^holidays\.(\d+)\.(date|name)$/;
const DUPLICATE_ERROR = 'validation.holidayDateDuplicate';

type RowField = 'date' | 'name';

export interface HolidaysSubmitPayload {
  kind: 'holidays';
  openSeq: number;
  input: UpdateHolidaysInput;
}

export interface HolidaysModalProps {
  openSeq: number;
  settledCalendar: WorkCalendarDto | undefined;
  baseStatus: BaseStatus;
  /** Danh sách mới nhất không còn lịch đang sửa, hoặc còn mà không được sửa nữa. */
  isBaseGone: boolean;
  scopeSummary: ReactNode;
  isSubmitting: boolean;
  submitError: unknown;
  staleDetectedSeq: number;
  /** Lượt mở còn hiệu lực. Phạm vi đã đổi thì màn đóng hộp ngay trong lần gọi này. */
  onCheckLive: () => boolean;
  onLoadLatest: () => Promise<WorkCalendarDto | null | undefined>;
  onRetryBase: () => void;
  onClose: () => void;
  onSubmit: (payload: HolidaysSubmitPayload) => void;
}

interface HolidaysFormState {
  rows: readonly HolidayRow[];
  choice: EffectiveChoice;
  choiceReset: boolean;
  base: WorkCalendarDto;
  /** Khóa dòng của từng ngày đang xung đột, để chọn lại chỉ đụng đúng dòng đó. */
  conflictKeys: Readonly<Record<string, string>>;
}

function sortByDate(rows: readonly HolidayRow[]): HolidayRow[] {
  return [...rows].sort((a, b) => a.date.localeCompare(b.date));
}

function rowsFromBase(holidays: readonly HolidayInput[]): HolidayRow[] {
  return sortByDate(holidays.map(({ date, name }) => ({ key: `h-${date}`, date, name })));
}

function initialForm(base: WorkCalendarDto): HolidaysFormState {
  return {
    rows: rowsFromBase(base.holidays),
    choice: defaultEffectiveChoice(base, new Date()),
    choiceReset: false,
    base,
    conflictKeys: {},
  };
}

/** Năm đang gõ dở (0002, 0020…) không tính là một năm để lọc. */
function yearOf(date: string): string | null {
  return /^[1-9]\d{3}-/.test(date) ? date.slice(0, 4) : null;
}

/** Lỗi theo chỉ số trong mảng đã gửi, đổi sang khóa dòng để không lệch khi lọc hay xóa dòng. */
function errorsByRow(
  errors: Record<string, string>,
  rowKeys: readonly string[],
): { rows: Record<string, string>; rest: Record<string, string> } {
  const rows: Record<string, string> = {};
  const rest: Record<string, string> = {};
  for (const [path, value] of Object.entries(errors)) {
    const match = ROW_ERROR_RE.exec(path);
    const rowKey = match ? rowKeys[Number(match[1])] : undefined;
    if (match && rowKey !== undefined) {
      rows[`${rowKey}.${match[2]}`] = value;
    } else {
      rest[path] = value;
    }
  }
  return { rows, rest };
}

interface HolidayRowFieldsProps {
  row: HolidayRow;
  index: number;
  readOnly: boolean;
  dateError: string | undefined;
  nameError: string | undefined;
  onChange: (key: string, field: RowField, value: string) => void;
  onRemove: (key: string) => void;
}

const HolidayRowFields = memo(function HolidayRowFields({
  row,
  index,
  readOnly,
  dateError,
  nameError,
  onChange,
  onRemove,
}: HolidayRowFieldsProps) {
  const { t } = useTranslation('sla');
  return (
    <Card
      padding="sm"
      data-testid={`sla-holiday-row-${index}`}
      style={{ backgroundColor: tokens.colors.background, borderColor: tokens.colors.border }}
    >
      <Group align="flex-start" wrap="wrap" gap="sm">
        <TextInput
          type="date"
          label={t('sla:calendars.holidays.date')}
          aria-label={t('sla:calendars.holidays.dateOf', { index })}
          description={row.date === '' ? undefined : formatYmd(row.date)}
          inputWrapperOrder={['label', 'input', 'description', 'error']}
          value={row.date}
          readOnly={readOnly}
          error={dateError}
          style={{ flex: '1 1 10rem', minWidth: 0 }}
          classNames={{ input: 'vpm-touch-input' }}
          styles={INPUT_STYLES}
          data-testid={`sla-holiday-date-${index}`}
          onChange={(event) => onChange(row.key, 'date', event.currentTarget.value)}
        />
        <TextInput
          label={t('sla:calendars.holidays.name')}
          aria-label={t('sla:calendars.holidays.nameOf', { index })}
          maxLength={200}
          value={row.name}
          readOnly={readOnly}
          error={nameError}
          style={{ flex: '2 1 14rem', minWidth: 0 }}
          classNames={{ input: 'vpm-touch-input' }}
          styles={INPUT_STYLES}
          data-testid={`sla-holiday-name-${index}`}
          onChange={(event) => onChange(row.key, 'name', event.currentTarget.value)}
        />
        <Button
          type="button"
          variant="default"
          className="vpm-touch-control"
          mt="lg"
          leftSection={<IconTrash size={16} aria-hidden="true" />}
          aria-label={t('sla:calendars.holidays.removeOf', { index })}
          disabled={readOnly}
          data-testid={`sla-holiday-remove-${index}`}
          onClick={() => onRemove(row.key)}
        >
          {t('sla:calendars.holidays.remove')}
        </Button>
      </Group>
    </Card>
  );
});

export function HolidaysModal({
  openSeq,
  settledCalendar,
  baseStatus,
  isBaseGone,
  scopeSummary,
  isSubmitting,
  submitError,
  staleDetectedSeq,
  onCheckLive,
  onLoadLatest,
  onRetryBase,
  onClose,
  onSubmit,
}: HolidaysModalProps) {
  const { t } = useTranslation(['sla', 'common', 'errors']);

  const [form, setForm] = useState<HolidaysFormState | null>(null);
  const [year, setYear] = useState<string | null>(null);
  // Dòng vừa thêm hoặc sửa vẫn hiện dù không khớp năm đang lọc, để không biến mất khi đang gõ.
  const [touchedKeys, setTouchedKeys] = useState<ReadonlySet<string>>(new Set());
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({});
  const [sentRowKeys, setSentRowKeys] = useState<readonly string[]>([]);
  const [dismissedError, setDismissedError] = useState<unknown>(null);
  const [seenError, setSeenError] = useState<unknown>(null);
  const [checkedRows, setCheckedRows] = useState<readonly HolidayRow[] | null>(null);
  // Từ lần Lưu báo lỗi kiểm tra tới khi ghép hoặc bỏ, lỗi trùng ngày theo sát các dòng.
  const [tracksDuplicates, setTracksDuplicates] = useState(false);
  const newRowSeqRef = useRef(0);
  const addButtonRef = useRef<HTMLButtonElement>(null);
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
    setForm(initialForm(settledCalendar));
  }
  // Mốc hẹn tới trong lúc hộp đang mở thì "giữ" không còn nghĩa: về mặc định và báo.
  if (form !== null && isKeepExpired(form.choice, form.base, new Date())) {
    expireKeepChoice(new Date());
  }
  // Đổi ngày hoặc xóa dòng: lỗi trùng ngày là đúng các dòng đang trùng, lỗi khác giữ nguyên.
  if (form !== null && form.rows !== checkedRows) {
    setCheckedRows(form.rows);
    if (tracksDuplicates) {
      const built = buildHolidaysUpdate(form.rows, form.base, form.choice, new Date());
      const duplicates = form.rows
        .filter(
          (_row, index) => !built.ok && built.errors[`holidays.${index}.date`] === DUPLICATE_ERROR,
        )
        .map((row) => [`${row.key}.date`, DUPLICATE_ERROR] as const);
      setClientErrors((prev) =>
        Object.fromEntries([
          ...Object.entries(prev).filter(([, error]) => error !== DUPLICATE_ERROR),
          ...duplicates,
        ]),
      );
    }
  }

  const staleBlocksSave = isStalePhaseBlockingSave(flow.phase);
  const readOnly = isSubmitting || staleBlocksSave;

  const serverErrors = useMemo(() => {
    if (submitError === null || submitError === undefined || submitError === dismissedError) {
      return { rows: {}, effective: undefined, general: null };
    }
    const { rows, rest } = errorsByRow(extractFieldErrors(t, submitError), sentRowKeys);
    const effective = rest['effective_from'];
    const hasField = Object.keys(rows).length > 0 || effective !== undefined;
    return { rows, effective, general: hasField ? null : translateApiError(t, submitError) };
  }, [t, submitError, dismissedError, sentRowKeys]);

  const rows = useMemo(() => form?.rows ?? [], [form]);
  const years = useMemo(() => {
    const found = new Set(rows.map((row) => yearOf(row.date)).filter((item) => item !== null));
    if (year !== null) {
      found.add(year);
    }
    return [...found].sort();
  }, [rows, year]);
  const activeYear = years.length >= 2 ? year : null;
  const isVisible = (row: HolidayRow) =>
    activeYear === null || yearOf(row.date) === activeYear || touchedKeys.has(row.key);

  const showYear = (next: string | null) => {
    setYear(next);
    setTouchedKeys(new Set());
  };

  /** Có lỗi ở dòng đang bị lọc ẩn thì bỏ lọc để thấy đủ các dòng lỗi. */
  const revealErrors = (rowErrors: Record<string, string>) => {
    const hasHidden = rows.some(
      (row) =>
        !isVisible(row) &&
        (Object.hasOwn(rowErrors, `${row.key}.date`) ||
          Object.hasOwn(rowErrors, `${row.key}.name`)),
    );
    if (hasHidden) {
      showYear(null);
    }
  };

  if (submitError !== seenError) {
    setSeenError(submitError);
    revealErrors(serverErrors.rows);
  }

  const clearErrors = useCallback(
    (keys: readonly string[]) => {
      setClientErrors((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([key]) => !keys.includes(key))),
      );
      setDismissedError(submitError);
    },
    [submitError],
  );

  const updateRows = useCallback(
    (update: (rows: readonly HolidayRow[]) => readonly HolidayRow[]) =>
      setForm((prev) => (prev === null ? prev : { ...prev, rows: update(prev.rows) })),
    [],
  );

  const { endChoices } = flow;

  const handleRowChange = useCallback(
    (key: string, field: RowField, value: string) => {
      clearErrors([`${key}.${field}`]);
      endChoices();
      setTouchedKeys((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
      updateRows((prev) => prev.map((row) => (row.key === key ? { ...row, [field]: value } : row)));
    },
    [clearErrors, endChoices, updateRows],
  );

  const handleRemove = useCallback(
    (key: string) => {
      clearErrors([`${key}.date`, `${key}.name`, 'holidays']);
      endChoices();
      updateRows((prev) => prev.filter((row) => row.key !== key));
      addButtonRef.current?.focus();
    },
    [clearErrors, endChoices, updateRows],
  );

  const nextRowKey = () => {
    newRowSeqRef.current += 1;
    return `new-${newRowSeqRef.current}`;
  };

  const handleAdd = () => {
    const key = nextRowKey();
    setDismissedError(submitError);
    endChoices();
    setTouchedKeys((prev) => new Set(prev).add(key));
    updateRows((prev) => [...prev, { key, date: '', name: '' }]);
  };

  const unchanged = useMemo(() => {
    if (form === null) {
      return false;
    }
    const built = buildHolidaysUpdate(form.rows, form.base, form.choice, new Date());
    return built.ok && !built.changed;
  }, [form]);

  const replaceBase = (keepMine: boolean) => {
    const { latest } = flow;
    if (form === null || latest === null || isBaseGoneRef.current || !flow.isCurrent()) {
      return;
    }
    const now = new Date();
    const carried = carryEffectiveChoice(form.choice, form.base, latest, now);
    const { merged, conflicts } = keepMine
      ? mergeHolidays(form.rows, form.base.holidays, latest.holidays)
      : { merged: rowsFromBase(latest.holidays), conflicts: [] };
    const conflictKeys = Object.fromEntries(
      conflicts.map(({ path }) => [
        path,
        merged.find((row) => row.date === path)?.key ?? nextRowKey(),
      ]),
    );
    setForm({
      rows: merged,
      base: latest,
      choice: keepMine ? carried.choice : defaultEffectiveChoice(latest, now),
      choiceReset: carried.reset,
      conflictKeys,
    });
    showYear(null);
    setClientErrors({});
    setTracksDuplicates(false);
    setDismissedError(submitError);
    flow.finishReplace(conflicts);
  };

  const handleResolve = (date: string, choice: StaleResolutionChoice) => {
    const { phase } = flow;
    // Lượt chọn đã kết thúc khi người dùng sửa tiếp sau khi chọn hết.
    const conflict =
      phase?.kind === 'resolving' && phase.closed !== true
        ? phase.conflicts.find((item) => item.path === date)
        : undefined;
    const key = form?.conflictKeys[date];
    if (conflict === undefined || key === undefined || !flow.isCurrent()) {
      return;
    }
    const name = choice === 'mine' ? conflict.mine : conflict.theirs;
    // Chỉ thay đúng dòng của xung đột này, không đụng dòng khác dù cùng ngày.
    updateRows((prev) => {
      const others = prev.filter((row) => row.key !== key);
      return name === null ? others : sortByDate([...others, { key, date, name }]);
    });
    flow.choose(date, choice);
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
    const rowKeys = form.rows.map((row) => row.key);
    const built = buildHolidaysUpdate(form.rows, form.base, form.choice, now);
    if (!built.ok) {
      const errors = errorsByRow(built.errors, rowKeys);
      setClientErrors({ ...errors.rest, ...errors.rows });
      setTracksDuplicates(true);
      revealErrors(errors.rows);
      return;
    }
    setClientErrors({});
    setSentRowKeys(rowKeys);
    onSubmit({ kind: 'holidays', openSeq, input: built.input });
  };

  const clientError = (key: string): string | undefined => {
    const errorKey = clientErrors[key];
    return errorKey === undefined ? undefined : t(`sla:${errorKey}`);
  };
  const rowError = (row: HolidayRow, field: RowField) =>
    clientError(`${row.key}.${field}`) ?? serverErrors.rows[`${row.key}.${field}`];

  const isReloading = baseStatus === 'loading';
  const retryButtonRef = useReloadFocus(isReloading);
  const renderReload = () => (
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
      {t(isReloading ? 'common:loading' : 'sla:calendars.form.baseUnavailable')}
    </AdminAlert>
  );

  const limitError = clientError('holidays');
  const visibleCount = rows.filter(isVisible).length;

  return (
    <FormModalShell
      opened
      title={t('sla:calendars.holidays.title')}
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
            formatPath={formatYmd}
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
          renderReload()
        )
      ) : (
        <Stack gap="md">
          {baseStatus !== 'ready' &&
          (flow.phase === null || flow.phase.kind === 'resolving' || isLoadedBaseGone)
            ? renderReload()
            : null}
          {scopeSummary}
          <Text size="sm" c={tokens.colors.muted}>
            {t('sla:calendars.ownHolidaysNote')}
          </Text>

          <Group justify="space-between" align="flex-end" wrap="wrap" gap="sm">
            <Text size="sm" c={tokens.colors.muted} data-testid="sla-holiday-count">
              {t('sla:calendars.holidays.count', { total: rows.length, max: MAX_HOLIDAYS })}
            </Text>
            {years.length >= 2 ? (
              <Select
                label={t('sla:calendars.holidays.year')}
                data={[
                  { value: ALL_YEARS, label: t('sla:calendars.holidays.allYears') },
                  ...years.map((item) => ({ value: item, label: item })),
                ]}
                value={activeYear ?? ALL_YEARS}
                allowDeselect={false}
                classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
                styles={INPUT_STYLES}
                data-testid="sla-holiday-year"
                onChange={(value) => showYear(value === ALL_YEARS ? null : value)}
              />
            ) : null}
          </Group>

          {limitError !== undefined ? <AdminAlert variant="danger">{limitError}</AdminAlert> : null}

          {rows.map((row, index) =>
            isVisible(row) ? (
              <HolidayRowFields
                key={row.key}
                row={row}
                index={index + 1}
                readOnly={readOnly}
                dateError={rowError(row, 'date')}
                nameError={rowError(row, 'name')}
                onChange={handleRowChange}
                onRemove={handleRemove}
              />
            ) : null,
          )}
          {visibleCount === 0 ? (
            <Text size="sm" c={tokens.colors.muted}>
              {t(
                rows.length === 0
                  ? 'sla:calendars.holidays.empty'
                  : 'sla:calendars.holidays.emptyYear',
              )}
            </Text>
          ) : null}

          <Group>
            <Button
              ref={addButtonRef}
              type="button"
              variant="default"
              className="vpm-touch-control"
              leftSection={<IconPlus size={16} aria-hidden="true" />}
              disabled={readOnly || rows.length >= MAX_HOLIDAYS}
              data-testid="sla-holiday-add"
              onClick={handleAdd}
            >
              {t('sla:calendars.holidays.add')}
            </Button>
          </Group>

          <EffectiveFromField
            base={form.base}
            choice={form.choice}
            readOnly={readOnly}
            error={clientError('effective_from') ?? serverErrors.effective}
            wasReset={form.choiceReset}
            onChange={(choice) => {
              clearErrors(['effective_from']);
              setForm((prev) => (prev === null ? prev : { ...prev, choice, choiceReset: false }));
            }}
          />
        </Stack>
      )}
    </FormModalShell>
  );
}
