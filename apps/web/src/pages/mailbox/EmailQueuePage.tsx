import {
  Button,
  Card,
  Group,
  Pagination,
  Select,
  SimpleGrid,
  Stack,
  Tabs,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconListDetails, IconSearch } from '@tabler/icons-react';
import { hashKey, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import {
  MANUAL_QUEUE_REASONS,
  type EmailListItemDto,
  type EmailQueueAlertDto,
  type ListEmailQueueQuery,
  type ManualQueueReason,
  type Page,
} from '@vpm/shared';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { ListStates } from '../../components/admin/ListStates';
import {
  ResponsiveRecords,
  type ResponsiveRecordAction,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { ListPreferences } from '../../components/ListPreferences';
import {
  dropEquipmentSearches,
  mailboxKeys,
  purgeMails,
  useEmailQueueAlert,
  useListEmailQueue,
} from '../../queries/mailbox';
import { useListPreferences, useListView } from '../../queries/preferences';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery, type DeniedQueryHandle } from '../users/useDeniedQuery';
import { useSettledQuery } from '../users/useSettledQuery';
import { LeftScopeNotice } from './LeftScopeNotice';
import { FROM_QUEUE_STATE, queuedMailPath } from './mail-return';
import { EM02_COLUMNS } from './mailbox-columns';
import { codeLabel, waitText } from './mailbox-format';
import { WholeWords } from './WholeWords';

const PAGE_SIZE = 50;
const ALL = '__all__';
const ALLOWED_FILTERS = { reason: MANUAL_QUEUE_REASONS } as const;
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };
const TABS = ['waiting', 'handled'] as const;

type QueueColumn = (typeof EM02_COLUMNS)[number];

/** Thẻ, trang và lọc của một lần xem, để quay lại từ chi tiết thì thấy đúng chỗ cũ. */
interface QueueView {
  handled: boolean;
  page: number;
  reason: ManualQueueReason | null;
  q: string;
}

const FIRST_VIEW: QueueView = { handled: false, page: 1, reason: null, q: '' };
/** Chỉ cần `total`. */
const COUNT_ONLY = { page: 1, page_size: 1 } as const;

const reasonOf = (value: unknown): ManualQueueReason | null =>
  MANUAL_QUEUE_REASONS.find((code) => code === value) ?? null;

/** Đang tải, lỗi hoặc bị từ chối thì chưa biết: không coi là 0, cũng không dùng lại số cũ. */
const totalOf = (
  query: UseQueryResult<Page<EmailListItemDto>, Error>,
  denied: DeniedQueryHandle,
): number | null =>
  denied.deniedError === null && query.isSuccess && query.fetchStatus === 'idle'
    ? query.data.total
    : null;

export function EmailQueuePage() {
  const { t } = useTranslation(['mailbox', 'common']);
  const navigate = useNavigate();
  const location = useLocation();
  const isDesktop = useMediaQuery('(min-width: 48em)', false, { getInitialValueInEffect: false });
  const { ready: sessionReady, userId } = useSessionReady({ permission: 'email.handle' });

  const { restored, remember } = useListView<QueueView>('EM-02');
  const prefs = useListPreferences({
    screenCode: 'EM-02',
    allowedColumns: EM02_COLUMNS,
    allowedFilters: ALLOWED_FILTERS,
  });
  const [view, setView] = useState<QueueView>(FIRST_VIEW);
  const [searchDraft, setSearchDraft] = useState('');
  /** Lần mở màn (mục trong lịch sử trình duyệt) đã áp lọc. `null` là chưa biết phải lọc gì. */
  const [appliedKey, setAppliedKey] = useState<string | null>(null);

  const applyView = (next: QueueView, key: string | null) => {
    setAppliedKey(key);
    setView(next);
    setSearchDraft(next.q);
  };
  if (sessionReady && appliedKey !== location.key) {
    if (restored !== undefined) {
      applyView(restored, location.key);
    } else if (!prefs.isPending) {
      applyView({ ...FIRST_VIEW, reason: reasonOf(prefs.filters['reason']) }, location.key);
    } else if (appliedKey !== null) {
      // Bấm lại menu mà lọc đã lưu còn đang tải: bỏ lọc cũ và chờ, như mở màn lần đầu.
      applyView(FIRST_VIEW, null);
    }
  }

  // Chỉ nhớ trong bộ nhớ. Địa chỉ của trang không chứa từ khóa, thẻ hay trang.
  useEffect(() => {
    if (appliedKey === location.key) {
      remember(view);
    }
  }, [appliedKey, location.key, remember, view]);

  const { handled, page, reason, q } = view;
  const isQueryable = appliedKey !== null;
  const hasFilters = reason !== null || q !== '';
  const listFilter: Partial<ListEmailQueueQuery> = {
    ...(reason !== null ? { reason } : {}),
    ...(q !== '' ? { q } : {}),
  };
  const queryClient = useQueryClient();
  const [forbidden, setForbidden] = useState<{
    userId: number | null;
    error: ApiRequestError;
  } | null>(null);
  const forbiddenError = forbidden?.userId === userId ? forbidden.error : null;
  const isForbidden = forbiddenError !== null;
  const forbiddenUserRef = useRef<{ userId: number | null; active: boolean }>({
    userId,
    active: false,
  });

  const listQuery = { ...listFilter, handled, page, page_size: PAGE_SIZE };
  const listKey = mailboxKeys.queue(userId, listQuery);
  const denied = useDeniedQuery(listKey);
  const isDenied = denied.deniedError !== null;
  const emailsQuery = useListEmailQueue(listQuery, isQueryable && !isForbidden && !isDenied);
  const source = toSourceState<Page<EmailListItemDto>>(emailsQuery, denied);
  const settledList = useSettledQuery<Page<EmailListItemDto>>(listKey);
  const otherTab = { ...listFilter, handled: !handled, ...COUNT_ONLY };
  const otherTabKey = mailboxKeys.queue(userId, otherTab);
  const otherTabDenied = useDeniedQuery(otherTabKey);
  const otherTabQuery = useListEmailQueue(
    otherTab,
    isQueryable && !isForbidden && otherTabDenied.deniedError === null,
  );
  const alertKey = mailboxKeys.queueAlert(userId);
  const alertDenied = useDeniedQuery(alertKey);
  const alertQuery = useEmailQueueAlert(
    isQueryable && !isForbidden && alertDenied.deniedError === null,
  );

  const listKeyHash = hashKey(listKey);
  const otherTabKeyHash = hashKey(otherTabKey);
  const alertKeyHash = hashKey(alertKey);

  // Ba truy vấn cùng cần `email.handle`: bất kỳ khóa nào trả 403 thì dọn cache một lần và khóa cả màn.
  useEffect(() => {
    if (forbiddenUserRef.current.userId !== userId) {
      forbiddenUserRef.current = { userId, active: false };
    }
    const watched = new Set([listKeyHash, otherTabKeyHash, alertKeyHash]);
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type !== 'updated' ||
        event.action.type !== 'error' ||
        !watched.has(event.query.queryHash)
      ) {
        return;
      }
      const error: unknown = event.action.error;
      if (
        error instanceof ApiRequestError &&
        error.status === 403 &&
        !forbiddenUserRef.current.active
      ) {
        forbiddenUserRef.current = { userId, active: true };
        setForbidden({ userId, error });
        purgeMails(queryClient, userId);
        dropEquipmentSearches(queryClient, userId);
      }
    });
  }, [alertKeyHash, listKeyHash, otherTabKeyHash, queryClient, userId]);

  // Chưa biết phải lọc gì thì khóa đang có không phải của màn, nên không đọc bản trong cache.
  const data = isQueryable && !isForbidden ? source.data : undefined;
  const emails = data?.items ?? [];
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));
  const isPastLastPage = data !== undefined && page > totalPages;
  if (isPastLastPage && settledList !== undefined) {
    setView({ ...view, page: totalPages });
  }

  const currentTotal = isQueryable && !isForbidden ? totalOf(emailsQuery, denied) : null;
  const otherTotal = isQueryable && !isForbidden ? totalOf(otherTabQuery, otherTabDenied) : null;
  const tabTotals = handled
    ? { waiting: otherTotal, handled: currentTotal }
    : { waiting: currentTotal, handled: otherTotal };
  const queueAlert: EmailQueueAlertDto | null =
    isQueryable && !isForbidden && alertDenied.deniedError === null && alertQuery.isSuccess
      ? alertQuery.data
      : null;

  /** Đổi thẻ hay đổi lọc đều về trang 1. */
  const changeView = (patch: Partial<Omit<QueueView, 'page'>>) => {
    setAppliedKey(location.key);
    setView((prev) => ({ ...prev, ...patch, page: 1 }));
  };
  const retryAll = () => {
    if (isForbidden) {
      forbiddenUserRef.current = { userId, active: false };
      setForbidden(null);
      denied.retry();
      otherTabDenied.retry();
      alertDenied.retry();
      return;
    }
    source.retry();
    otherTabDenied.retry();
    alertDenied.retry();
    if (alertDenied.deniedError === null && alertQuery.isError) {
      void alertQuery.refetch();
    }
  };
  const clearFilters = () => {
    setSearchDraft('');
    changeView({ reason: null, q: '' });
  };
  const handleSearch = (event: FormEvent) => {
    event.preventDefault();
    changeView({ q: searchDraft.normalize('NFC').trim() });
  };

  const columnOptions = useMemo(
    () => EM02_COLUMNS.map((col) => ({ value: col, label: t(`mailbox:queue.columns.${col}`) })),
    [t],
  );

  const loadedAt = emailsQuery.dataUpdatedAt;
  const columns = useMemo<ResponsiveRecordColumn<EmailListItemDto>[]>(() => {
    const dash = t('mailbox:emptyValue');
    const renderers: Record<QueueColumn, ResponsiveRecordColumn<EmailListItemDto>['render']> = {
      waiting: (email) => waitText(t, email.received_at, loadedAt),
      reason: (email) => (email.reason === null ? dash : codeLabel(t, 'reasons', email.reason)),
      reference_no: (email) => <WholeWords>{email.reference_no || dash}</WholeWords>,
      terminal_no: (email) => <WholeWords>{email.terminal_no || dash}</WholeWords>,
      step: (email) => <WholeWords>{email.step || dash}</WholeWords>,
      equipment: (email) => <EquipmentCell email={email} />,
    };
    const column = (col: QueueColumn): ResponsiveRecordColumn<EmailListItemDto> => ({
      key: col,
      header: t(`mailbox:queue.columns.${col}`),
      mobile: 'meta',
      render: renderers[col],
    });
    const shown = EM02_COLUMNS.filter((col) => prefs.columns.includes(col));
    const isBeforeSubject = (col: QueueColumn) => col === 'waiting' || col === 'reason';
    return [
      ...shown.filter(isBeforeSubject).map(column),
      {
        key: 'subject',
        header: t('mailbox:queue.columns.subject'),
        mobile: 'title',
        render: (email) => email.subject || t('mailbox:noSubject'),
      },
      ...shown.filter((col) => !isBeforeSubject(col)).map(column),
    ];
  }, [t, prefs.columns, loadedAt]);

  const rowActions: ResponsiveRecordAction<EmailListItemDto>[] = [
    {
      key: 'open',
      label: t('mailbox:list.open'),
      ariaLabel: (email) =>
        t('mailbox:list.openEmail', { subject: email.subject || t('mailbox:noSubject') }),
      icon: <IconListDetails size={14} aria-hidden="true" />,
      onClick: (email) => void navigate(queuedMailPath(email.id), { state: FROM_QUEUE_STATE }),
    },
  ];

  const activeTab = handled ? 'handled' : 'waiting';
  const tabLabel = (tab: (typeof TABS)[number]) => {
    const label = t(`mailbox:queue.tabs.${tab}`);
    const total = tabTotals[tab];
    return total === null ? label : t('mailbox:queue.tabs.withTotal', { label, total });
  };

  const queueAlertMessage = (() => {
    if (queueAlert === null || (!queueAlert.over_count && !queueAlert.over_wait)) {
      return null;
    }
    if (queueAlert.over_count && queueAlert.over_wait) {
      return t('mailbox:queue.tooManyAndTooLong', {
        count: queueAlert.waiting,
        limit: queueAlert.max_waiting,
        minutes: queueAlert.wait_minutes,
      });
    }
    if (queueAlert.over_count) {
      return t('mailbox:queue.tooMany', {
        count: queueAlert.waiting,
        limit: queueAlert.max_waiting,
      });
    }
    return t('mailbox:queue.tooLong', { minutes: queueAlert.wait_minutes });
  })();

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <Stack gap={4} style={{ minWidth: 0 }}>
          <Title order={1}>{t('mailbox:queue.title')}</Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('mailbox:queue.subtitle')}
          </Text>
        </Stack>
        <ListPreferences
          state={prefs}
          options={columnOptions}
          filters={reason !== null ? { reason } : {}}
          onReset={clearFilters}
        />
      </Group>

      <LeftScopeNotice />
      {queueAlertMessage !== null ? (
        <AdminAlert variant="warning">{queueAlertMessage}</AdminAlert>
      ) : null}

      <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
        <Stack gap="md">
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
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
            <Select
              label={t('mailbox:list.filters.reason')}
              data={[
                { value: ALL, label: t('mailbox:list.filters.reasonAll') },
                ...MANUAL_QUEUE_REASONS.map((code) => ({
                  value: code,
                  label: codeLabel(t, 'reasons', code),
                })),
              ]}
              value={reason ?? ALL}
              allowDeselect={false}
              classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
              styles={INPUT_STYLES}
              onChange={(value) => changeView({ reason: reasonOf(value) })}
            />
          </SimpleGrid>
          {hasFilters ? (
            <Group justify="flex-end">
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                onClick={clearFilters}
              >
                {t('common:clearFilters')}
              </Button>
            </Group>
          ) : null}
        </Stack>
      </Card>

      <Tabs
        value={activeTab}
        classNames={{ tab: 'vpm-touch-control' }}
        onChange={(value) => changeView({ handled: value === 'handled' })}
      >
        <Tabs.List aria-label={t('mailbox:queue.tabs.label')}>
          {TABS.map((tab) => (
            <Tabs.Tab key={tab} value={tab} data-testid={`queue-tab-${tab}`}>
              {tabLabel(tab)}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        <Tabs.Panel value={activeTab} pt="lg">
          <ListStates
            isLoading={!isQueryable || (!isForbidden && (source.isPending || isPastLastPage))}
            error={isQueryable ? (forbiddenError ?? denied.deniedError ?? emailsQuery.error) : null}
            onRetry={retryAll}
            isEmpty={emails.length === 0}
            emptyMessage={t(`mailbox:queue.empty.${hasFilters ? 'noMatches' : activeTab}`)}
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
                    onChange={(next) => setView((prev) => ({ ...prev, page: next }))}
                  />
                </Group>
              ) : null}
            </Stack>
          </ListStates>
        </Tabs.Panel>
      </Tabs>
    </Stack>
  );
}

/** Máy hiệu lực, trạm và nguồn. Máy khớp từ chính thư này không cần ghi nguồn. */
function EquipmentCell({
  email: { equipment, equipment_from: from },
}: {
  email: EmailListItemDto;
}) {
  const { t } = useTranslation('mailbox');
  if (equipment === null) {
    return t('mailbox:emptyValue');
  }
  const notes = [
    equipment.station.name,
    ...(from === 'MANUAL' || from === 'INCIDENT' ? [t(`mailbox:queue.equipmentFrom.${from}`)] : []),
  ];
  // Dùng `span` vì trên điện thoại ô nằm trong thẻ `p`.
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <span>{equipment.terminal_no ?? equipment.serial_no}</span>
      {notes.map((note) => (
        <Text key={note} component="span" size="xs" c={tokens.colors.muted}>
          {note}
        </Text>
      ))}
    </span>
  );
}
