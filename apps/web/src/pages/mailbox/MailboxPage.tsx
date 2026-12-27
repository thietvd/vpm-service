import {
  Button,
  Card,
  Checkbox,
  Group,
  Pagination,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconListDetails, IconSearch } from '@tabler/icons-react';
import {
  EMAIL_STATES,
  listEmailMessagesQuerySchema,
  MANUAL_QUEUE_REASONS,
  SKIP_REASONS,
  type EmailListItemDto,
  type EmailState,
  type ListEmailMessagesQuery,
  type Page,
} from '@vpm/shared';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { ListStates } from '../../components/admin/ListStates';
import {
  ResponsiveRecords,
  type ResponsiveRecordAction,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { ListPreferences } from '../../components/ListPreferences';
import { mailboxKeys, useListEmailMessages } from '../../queries/mailbox';
import { useListPreferences, useListView } from '../../queries/preferences';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { useSettledQuery } from '../users/useSettledQuery';
import { formatUserDateTime } from '../users/user-helpers';
import { EmailStateBadge } from './EmailStateBadge';
import { LeftScopeNotice } from './LeftScopeNotice';
import { FROM_MAILBOX_STATE, mailPath } from './mail-return';
import { EM01_COLUMNS } from './mailbox-columns';
import { codeLabel } from './mailbox-format';

const PAGE_SIZE = 50;
const ALL = '__all__';
const TMS_LIFECYCLE = 'TMS_KHONG_KHOP';
const REASONS = [...SKIP_REASONS, ...MANUAL_QUEUE_REASONS] as const;
const ALLOWED_FILTERS = {
  state: EMAIL_STATES,
  reason: REASONS,
  lifecycle: [TMS_LIFECYCLE],
} as const;
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };
const CHECKBOX_STYLES = {
  root: { minHeight: tokens.spacing['touch-target'], display: 'flex', alignItems: 'center' },
  body: { alignItems: 'center' },
  label: {
    display: 'flex',
    alignItems: 'center',
    minHeight: tokens.spacing['touch-target'],
    minWidth: tokens.spacing['touch-target'],
  },
} as const;

type EmailColumn = (typeof EM01_COLUMNS)[number];
type EmailReason = (typeof REASONS)[number];

interface MailboxFilters {
  state: EmailState | null;
  reason: EmailReason | null;
  tmsOnly: boolean;
  q: string;
  from: string;
  to: string;
}

/** Trang và lọc của một lần xem, để quay lại từ chi tiết thì thấy đúng chỗ cũ. */
interface MailboxView {
  page: number;
  filters: MailboxFilters;
}

const EMPTY_FILTERS: MailboxFilters = {
  state: null,
  reason: null,
  tmsOnly: false,
  q: '',
  from: '',
  to: '',
};

const oneOf = <T extends string>(codes: readonly T[], value: unknown): T | null =>
  codes.find((code) => code === value) ?? null;

/** Dấu màn tự gắn vào lần điều hướng bỏ `?state=`. Điều hướng từ nơi khác không có. */
const keptViewOf = (state: unknown): unknown =>
  typeof state === 'object' && state !== null && 'keepViewOf' in state
    ? state.keepViewOf
    : undefined;

type BuiltQuery =
  | { ok: true; query: ListEmailMessagesQuery }
  | { ok: false; fromError: string | null; toError: string | null };

function buildQuery({ state, reason, tmsOnly, q, from, to }: MailboxFilters, page: number) {
  const parsed = listEmailMessagesQuerySchema.safeParse({
    page: String(page),
    page_size: String(PAGE_SIZE),
    ...(state !== null ? { state } : {}),
    ...(reason !== null ? { reason } : {}),
    ...(tmsOnly ? { lifecycle: TMS_LIFECYCLE } : {}),
    ...(q !== '' ? { q } : {}),
    ...(from !== '' ? { received_from: from } : {}),
    ...(to !== '' ? { received_to: to } : {}),
  });
  if (parsed.success) {
    return { ok: true, query: parsed.data } satisfies BuiltQuery;
  }
  const issueOf = (field: string) => parsed.error.issues.find((issue) => issue.path[0] === field);
  const toIssue = issueOf('received_to');
  return {
    ok: false,
    fromError: issueOf('received_from') ? 'mailbox:list.filters.invalidDate' : null,
    toError: toIssue
      ? `mailbox:list.filters.${from !== '' && from > to ? 'invalidRange' : 'invalidDate'}`
      : null,
  } satisfies BuiltQuery;
}

/** Ô có hai dòng. Dùng `span` vì trên điện thoại ô nằm trong thẻ `p`. */
function TwoLines({ first, second }: { first: ReactNode; second: string | null }) {
  return (
    <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
      <span>{first}</span>
      {second !== null ? (
        <Text component="span" size="xs" c={tokens.colors.muted}>
          {second}
        </Text>
      ) : null}
    </span>
  );
}

/** Mã và bước không bị ngắt giữa từ trong bảng. Chuỗi dài quá bề rộng này vẫn xuống dòng. */
function WholeWords({ children }: { children: string }) {
  return (
    <span style={{ display: 'inline-block', maxWidth: 180, overflowWrap: 'break-word' }}>
      {children}
    </span>
  );
}

export function MailboxPage() {
  const { t } = useTranslation(['mailbox', 'common']);
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const isDesktop = useMediaQuery('(min-width: 48em)', false, { getInitialValueInEffect: false });
  const { ready: sessionReady, userId } = useSessionReady({ permission: 'email.handle' });

  const { restored, remember } = useListView<MailboxView>('EM-01');
  const prefs = useListPreferences({
    screenCode: 'EM-01',
    allowedColumns: EM01_COLUMNS,
    allowedFilters: ALLOWED_FILTERS,
  });
  const [filters, setFilters] = useState<MailboxFilters>(EMPTY_FILTERS);
  const [searchDraft, setSearchDraft] = useState('');
  const [page, setPage] = useState(1);
  /** Lần mở màn (mục trong lịch sử trình duyệt) đã áp lọc. `null` là chưa biết phải lọc gì. */
  const [appliedKey, setAppliedKey] = useState<string | null>(null);
  /** Lần xem đang hiện: mục lịch sử đã đặt ra bộ lọc. Màn tự bỏ `?state=` thì vẫn là lần xem đó. */
  const [viewKey, setViewKey] = useState<string | null>(null);

  const applyView = (view: MailboxView) => {
    setAppliedKey(location.key);
    setViewKey(location.key);
    setFilters(view.filters);
    setSearchDraft(view.filters.q);
    setPage(view.page);
  };

  // Mã lạ trên địa chỉ coi như không có.
  const urlState = oneOf(EMAIL_STATES, searchParams.get('state'));
  if (sessionReady && appliedKey !== location.key) {
    if (restored !== undefined && (urlState === null || restored.filters.state === urlState)) {
      applyView(restored);
    } else if (urlState !== null) {
      applyView({ page: 1, filters: { ...EMPTY_FILTERS, state: urlState } });
    } else if (appliedKey !== null && keptViewOf(location.state) === viewKey) {
      // Màn tự bỏ `?state=` khi người dùng đổi lọc: giữ lọc và trang. Bấm lại menu cũng là
      // `Replace` nhưng không có dấu này, nên theo lọc đã lưu.
      setAppliedKey(location.key);
    } else if (!prefs.isPending) {
      const saved = prefs.filters;
      applyView({
        page: 1,
        filters: {
          ...EMPTY_FILTERS,
          state: oneOf(EMAIL_STATES, saved['state']),
          reason: oneOf(REASONS, saved['reason']),
          tmsOnly: saved['lifecycle'] === TMS_LIFECYCLE,
        },
      });
    } else if (appliedKey !== null) {
      // Sang lần mở mới mà lọc đã lưu còn đang tải: bỏ lọc cũ và chờ, như mở màn lần đầu.
      applyView({ page: 1, filters: EMPTY_FILTERS });
      setAppliedKey(null);
    }
  }

  // Chỉ nhớ trong bộ nhớ. Địa chỉ của trang không chứa từ khóa, trang hay ngày.
  useEffect(() => {
    if (appliedKey === location.key) {
      remember({ page, filters });
    }
  }, [appliedKey, location.key, remember, page, filters]);

  const built = useMemo(() => buildQuery(filters, page), [filters, page]);
  const listQuery = built.ok ? built.query : undefined;
  const isQueryable = appliedKey !== null && listQuery !== undefined;

  const listKey = mailboxKeys.list(userId, listQuery);
  const denied = useDeniedQuery(listKey);
  const isDenied = denied.deniedError !== null;
  const emailsQuery = useListEmailMessages(listQuery, isQueryable && !isDenied);
  const source = toSourceState<Page<EmailListItemDto>>(emailsQuery, denied);
  const settledList = useSettledQuery<Page<EmailListItemDto>>(listKey);
  // Chưa biết phải lọc gì thì khóa đang có không phải của màn, nên không đọc bản trong cache.
  const data = isQueryable ? source.data : undefined;
  const emails = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const isPastLastPage = data !== undefined && page > totalPages;
  if (isPastLastPage && settledList !== undefined) {
    setPage(totalPages);
  }

  const changeFilters = (patch: Partial<MailboxFilters>) => {
    setAppliedKey(location.key);
    setFilters((prev) => ({ ...prev, ...patch }));
    setPage(1);
    if (searchParams.has('state')) {
      void navigate({ search: '' }, { replace: true, state: { keepViewOf: viewKey } });
    }
  };

  const clearFilters = () => {
    setSearchDraft('');
    changeFilters(EMPTY_FILTERS);
  };

  const handleSearch = (event: FormEvent) => {
    event.preventDefault();
    changeFilters({ q: searchDraft.trim() });
  };

  const columnOptions = useMemo(
    () => EM01_COLUMNS.map((col) => ({ value: col, label: t(`mailbox:list.columns.${col}`) })),
    [t],
  );

  const columns = useMemo<ResponsiveRecordColumn<EmailListItemDto>[]>(() => {
    const dash = t('mailbox:emptyValue');
    const renderers: Record<EmailColumn, ResponsiveRecordColumn<EmailListItemDto>['render']> = {
      received_at: (email) => formatUserDateTime(email.received_at, dash),
      state: (email) => (
        <TwoLines
          first={<EmailStateBadge state={email.state} />}
          second={email.reason === null ? null : codeLabel(t, 'reasons', email.reason)}
        />
      ),
      reference_no: (email) => <WholeWords>{email.reference_no || dash}</WholeWords>,
      step: (email) => <WholeWords>{email.step || dash}</WholeWords>,
      equipment: ({ equipment, terminal_no }) => (
        <TwoLines
          first={equipment?.terminal_no ?? terminal_no ?? equipment?.serial_no ?? dash}
          second={equipment?.station.name ?? null}
        />
      ),
      sender: (email) => email.sender,
    };
    const column = (col: EmailColumn): ResponsiveRecordColumn<EmailListItemDto> => ({
      key: col,
      header: t(`mailbox:list.columns.${col}`),
      mobile: col === 'sender' ? 'hidden' : 'meta',
      render: renderers[col],
    });
    const shown = EM01_COLUMNS.filter((col) => prefs.columns.includes(col));
    return [
      ...shown.filter((col) => col === 'received_at').map(column),
      {
        key: 'subject',
        header: t('mailbox:list.columns.subject'),
        mobile: 'title',
        render: (email) => email.subject || t('mailbox:noSubject'),
      },
      ...shown.filter((col) => col !== 'received_at').map(column),
    ];
  }, [t, prefs.columns]);

  const rowActions: ResponsiveRecordAction<EmailListItemDto>[] = [
    {
      key: 'open',
      label: t('mailbox:list.open'),
      ariaLabel: (email) =>
        t('mailbox:list.openEmail', { subject: email.subject || t('mailbox:noSubject') }),
      icon: <IconListDetails size={14} aria-hidden="true" />,
      onClick: (email) => void navigate(mailPath(email.id), { state: FROM_MAILBOX_STATE }),
    },
  ];

  const reasonOptions = (codes: readonly EmailReason[]) =>
    codes.map((code) => ({ value: code, label: codeLabel(t, 'reasons', code) }));

  const hasFilters = Object.entries(filters).some(
    ([key, value]) => value !== EMPTY_FILTERS[key as keyof MailboxFilters],
  );

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <Stack gap={4} style={{ minWidth: 0 }}>
          <Title order={1}>{t('mailbox:list.title')}</Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('mailbox:list.subtitle')}
          </Text>
        </Stack>
        <ListPreferences
          state={prefs}
          options={columnOptions}
          filters={
            // Lọc theo `?state=` chỉ là tạm: lưu cột lúc này phải giữ lọc đã lưu.
            urlState !== null
              ? prefs.filters
              : {
                  ...(filters.state !== null ? { state: filters.state } : {}),
                  ...(filters.reason !== null ? { reason: filters.reason } : {}),
                  ...(filters.tmsOnly ? { lifecycle: TMS_LIFECYCLE } : {}),
                }
          }
          onReset={clearFilters}
        />
      </Group>

      <LeftScopeNotice />

      <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
        <Stack gap="md">
          <form onSubmit={handleSearch}>
            <Group align="flex-end" wrap="wrap" gap="sm">
              <TextInput
                label={t('mailbox:list.filters.search')}
                placeholder={t('mailbox:list.filters.searchPlaceholder')}
                value={searchDraft}
                maxLength={200}
                style={{ flex: '1 1 200px', minWidth: 0 }}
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
                {t('mailbox:list.filters.apply')}
              </Button>
            </Group>
          </form>
          <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
            <Select
              label={t('mailbox:list.filters.state')}
              data={[
                { value: ALL, label: t('mailbox:list.filters.stateAll') },
                ...EMAIL_STATES.map((code) => ({
                  value: code,
                  label: codeLabel(t, 'states', code),
                })),
              ]}
              value={filters.state ?? ALL}
              allowDeselect={false}
              classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
              styles={INPUT_STYLES}
              onChange={(value) => changeFilters({ state: oneOf(EMAIL_STATES, value) })}
            />
            <Select
              label={t('mailbox:list.filters.reason')}
              data={[
                { value: ALL, label: t('mailbox:list.filters.reasonAll') },
                {
                  group: t('mailbox:list.filters.reasonSkip'),
                  items: reasonOptions(SKIP_REASONS),
                },
                {
                  group: t('mailbox:list.filters.reasonQueue'),
                  items: reasonOptions(MANUAL_QUEUE_REASONS),
                },
              ]}
              value={filters.reason ?? ALL}
              allowDeselect={false}
              classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
              styles={INPUT_STYLES}
              onChange={(value) => changeFilters({ reason: oneOf(REASONS, value) })}
            />
            <TextInput
              type="date"
              label={t('mailbox:list.filters.from')}
              value={filters.from}
              error={!built.ok && built.fromError !== null ? t(built.fromError) : null}
              classNames={{ input: 'vpm-touch-input' }}
              styles={INPUT_STYLES}
              onChange={(event) => changeFilters({ from: event.currentTarget.value })}
            />
            <TextInput
              type="date"
              label={t('mailbox:list.filters.to')}
              value={filters.to}
              error={!built.ok && built.toError !== null ? t(built.toError) : null}
              classNames={{ input: 'vpm-touch-input' }}
              styles={INPUT_STYLES}
              onChange={(event) => changeFilters({ to: event.currentTarget.value })}
            />
          </SimpleGrid>
          <Group justify="space-between" wrap="wrap" gap="sm">
            <Checkbox
              label={t('mailbox:list.filters.tmsOnly')}
              checked={filters.tmsOnly}
              styles={CHECKBOX_STYLES}
              onChange={(event) => changeFilters({ tmsOnly: event.currentTarget.checked })}
            />
            {hasFilters ? (
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                onClick={clearFilters}
              >
                {t('common:clearFilters')}
              </Button>
            ) : null}
          </Group>
          {data !== undefined ? (
            <Text size="sm" c={tokens.colors.muted} data-testid="mailbox-total">
              {t('mailbox:list.summaryCount', { count: total })}
            </Text>
          ) : null}
        </Stack>
      </Card>

      {/* Ngày sai thì lỗi đã hiện tại ô, không có gì để liệt kê. */}
      {built.ok ? (
        <ListStates
          isLoading={!isQueryable || source.isPending || isPastLastPage}
          error={isQueryable ? (denied.deniedError ?? emailsQuery.error) : null}
          onRetry={source.retry}
          isEmpty={emails.length === 0}
          emptyMessage={t(`mailbox:list.empty.${hasFilters ? 'noMatches' : 'none'}`)}
          hasFilters={hasFilters}
          onClearFilters={clearFilters}
        >
          <Stack gap="md">
            <ResponsiveRecords
              records={emails}
              getKey={(email) => email.id}
              getTestId={(email) => `email-row-${email.id}`}
              columns={columns}
              actions={rowActions}
              actionsHeader={t('mailbox:list.actionsHeader')}
              minTableWidth={1100}
            />
            {totalPages > 1 ? (
              <Group justify={isDesktop ? 'flex-end' : 'center'}>
                <Pagination
                  total={totalPages}
                  value={page}
                  siblings={isDesktop ? 1 : 0}
                  classNames={{ control: 'vpm-touch-control' }}
                  getControlProps={(control) => ({
                    'aria-label': t(`mailbox:list.pagination.${control}`),
                  })}
                  getItemProps={(item) => ({
                    'aria-label': t('mailbox:list.pagination.page', { page: item }),
                  })}
                  onChange={setPage}
                />
              </Group>
            ) : null}
          </Stack>
        </ListStates>
      ) : null}
    </Stack>
  );
}
