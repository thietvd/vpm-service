import {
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
  Title,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconListDetails, IconPlus, IconSearch } from '@tabler/icons-react';
import type { CustomerDto, ListCustomersQuery, Page } from '@vpm/shared';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ListStates } from '../../components/admin/ListStates';
import {
  ResponsiveRecords,
  type ResponsiveRecordAction,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { ListPreferences } from '../../components/ListPreferences';
import { customersKeys, useCustomerMutations, useListCustomers } from '../../queries/customers';
import { useListPreferences, useListView } from '../../queries/preferences';
import { useSession } from '../../session/useSession';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery, type SourceState } from '../users/useDeniedQuery';
import { useSettledQuery } from '../users/useSettledQuery';
import { formatUserDateTime } from '../users/user-helpers';
import { CU01_COLUMNS } from './customer-columns';
import { CustomerFormModal, type CustomerFormSubmitPayload } from './CustomerFormModal';
import { useRecordModal } from './useRecordModal';
import { SavedNotice } from './WriteFeedback';

const PAGE_SIZE = 50;
const ALL = '__all__';
const ALLOWED_FILTERS = { active: 'boolean' } as const;
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

type CustomerColumn = (typeof CU01_COLUMNS)[number];

interface CustomerFilters {
  q: string;
  active: boolean | null;
}

const EMPTY_FILTERS: CustomerFilters = { q: '', active: null };

/** Danh sách khi chưa biết phải lọc gì: như đang tải, không có đường nào gọi GET. */
const FILTERS_PENDING = {
  query: { status: 'pending', fetchStatus: 'fetching', dataUpdatedAt: 0, isSuccess: false },
  source: {
    data: undefined,
    isPending: true,
    isReady: false,
    isFailed: false,
    retry: () => undefined,
  } satisfies SourceState<Page<CustomerDto>>,
  error: null,
} as const;

export function CustomersPage() {
  const { t } = useTranslation(['customers', 'common']);
  const navigate = useNavigate();
  const { can } = useSession();
  const isDesktop = useMediaQuery('(min-width: 48em)', false, { getInitialValueInEffect: false });
  const { ready: sessionReady, userId } = useSessionReady({ permission: 'customer.view' });
  const canManage = can('customer.manage');
  const mutations = useCustomerMutations();

  const { restored, remember } = useListView<Partial<ListCustomersQuery>>('CU-01');
  const prefs = useListPreferences({
    screenCode: 'CU-01',
    allowedColumns: CU01_COLUMNS,
    allowedFilters: ALLOWED_FILTERS,
  });
  const [filters, setFilters] = useState<CustomerFilters>(EMPTY_FILTERS);
  const [searchDraft, setSearchDraft] = useState('');
  const [page, setPage] = useState(1);
  const [filtersInitialized, setFiltersInitialized] = useState(false);

  // Áp đúng một lần: quay lại từ chi tiết thì lấy trang và lọc vừa xem, không thì lấy lọc đã lưu.
  if (!filtersInitialized && (restored !== undefined || !prefs.isPending)) {
    setFiltersInitialized(true);
    if (restored !== undefined) {
      setFilters({ q: restored.q ?? '', active: restored.active ?? null });
      setSearchDraft(restored.q ?? '');
      setPage(restored.page ?? 1);
    } else {
      const { active } = prefs.filters;
      setFilters({ q: '', active: typeof active === 'boolean' ? active : null });
    }
  }

  const listQuery = useMemo<Partial<ListCustomersQuery>>(
    () => ({
      page,
      page_size: PAGE_SIZE,
      ...(filters.q !== '' ? { q: filters.q } : {}),
      ...(filters.active !== null ? { active: filters.active } : {}),
    }),
    [page, filters],
  );
  // Chỉ nhớ trong bộ nhớ. URL của trang không chứa từ khóa, trang hay bộ lọc.
  useEffect(() => {
    if (filtersInitialized) {
      remember(listQuery);
    }
  }, [filtersInitialized, remember, listQuery]);

  const listKey = customersKeys.listCustomers(userId, listQuery);
  const denied = useDeniedQuery(listKey);
  const isDenied = denied.deniedError !== null;
  const customersQuery = useListCustomers(
    listQuery,
    sessionReady && filtersInitialized && !isDenied,
  );
  // Chưa áp lọc đã lưu thì khóa đang có không phải của màn, mà truy vấn chưa bật vẫn trả bản hay lỗi
  // trong cache. Hiển thị, mở hộp, xác nhận tải lại và thử lại đều lấy từ đây.
  const list = filtersInitialized
    ? {
        query: customersQuery,
        source: toSourceState(customersQuery, denied),
        error: denied.deniedError ?? customersQuery.error,
      }
    : FILTERS_PENDING;
  const { source } = list;
  const settledList = useSettledQuery<Page<CustomerDto>>(listKey);
  const customers = source.data?.items ?? [];

  const total = source.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const isPastLastPage = source.isReady && page > totalPages;

  const record = useRecordModal<CustomerDto>({
    queryKey: listKey,
    query: list.query,
    isDenied,
    write: mutations,
  });
  const { modal, saved } = record;

  // Đang mở hộp mà đổi trang thì nguồn của hộp đổi theo, nên chờ đóng hộp rồi mới lùi. GET sau ghi
  // bị tạm dừng hay bị hủy thì tổng đang có là tổng cũ, chưa được lùi theo nó.
  if (isPastLastPage && settledList !== undefined && modal === null) {
    setPage(totalPages);
  }

  const changeFilters = (patch: Partial<CustomerFilters>) => {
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

  const openDetail = (id: number) => void navigate(`/khach-hang/${id}`);

  const handleSubmit = (payload: CustomerFormSubmitPayload) => {
    if (payload.kind !== 'create') {
      return;
    }
    void record.submit({ openSeq: payload.openSeq, targetId: null }, (expectedScope) =>
      mutations.create({ input: payload.input, expectedScope }),
    );
  };

  const columnOptions = useMemo(
    () => CU01_COLUMNS.map((col) => ({ value: col, label: t(`customers:customer.fields.${col}`) })),
    [t],
  );

  const columns = useMemo<ResponsiveRecordColumn<CustomerDto>[]>(() => {
    const dash = t('customers:customer.emptyValue');
    const renderers: Record<CustomerColumn, ResponsiveRecordColumn<CustomerDto>['render']> = {
      alias: (customer) => customer.alias ?? dash,
      register_address: (customer) => customer.register_address,
      email: (customer) => customer.email ?? dash,
      level: (customer) =>
        customer.level === null
          ? t('customers:customer.levelNone')
          : t(`customers:customer.levels.${customer.level}`),
      active: (customer) => (
        <Badge
          component="span"
          variant="light"
          color={customer.active ? 'teal' : 'gray'}
          style={{ minWidth: 'max-content' }}
        >
          {t(`customers:customer.status.${customer.active ? 'active' : 'inactive'}`)}
        </Badge>
      ),
      updated_at: (customer) => formatUserDateTime(customer.updated_at, dash),
    };
    return [
      {
        key: 'name',
        header: t('customers:customer.fields.name'),
        mobile: 'title',
        render: (customer) => customer.name,
      },
      ...CU01_COLUMNS.filter((col) => prefs.columns.includes(col)).map(
        (col): ResponsiveRecordColumn<CustomerDto> => ({
          key: col,
          header: t(`customers:customer.fields.${col}`),
          mobile: 'meta',
          render: renderers[col],
        }),
      ),
    ];
  }, [t, prefs.columns]);

  const rowActions: ResponsiveRecordAction<CustomerDto>[] = [
    {
      key: 'open',
      label: t('customers:list.actions.open'),
      ariaLabel: (customer) => t('customers:list.actions.openCustomer', { name: customer.name }),
      icon: <IconListDetails size={14} aria-hidden="true" />,
      onClick: (customer) => openDetail(customer.id),
    },
  ];

  const hasFilters = filters.q !== '' || filters.active !== null;

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <Stack gap={4} style={{ minWidth: 0 }}>
          <Title order={1}>{t('customers:list.title')}</Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('customers:list.subtitle')}
          </Text>
        </Stack>
        <Group wrap="wrap" gap="xs">
          <ListPreferences
            state={prefs}
            options={columnOptions}
            filters={filters.active !== null ? { active: filters.active } : {}}
            onReset={clearFilters}
          />
          {canManage ? (
            <Button
              type="button"
              className="vpm-touch-control"
              disabled={record.isLocked}
              leftSection={<IconPlus size={16} aria-hidden="true" />}
              onClick={() => record.open({ kind: 'create' })}
            >
              {t('customers:list.actions.create')}
            </Button>
          ) : null}
        </Group>
      </Group>

      <SavedNotice
        name={saved?.name ?? null}
        needsReload={record.needsReload}
        onReload={source.retry}
        onDismiss={record.dismissSaved}
        action={
          saved !== null ? (
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={() => openDetail(saved.id)}
            >
              {t('customers:list.actions.openSaved')}
            </Button>
          ) : null
        }
      />

      <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
        <Stack gap="md">
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
            <form onSubmit={handleSearch}>
              <Group align="flex-end" wrap="wrap" gap="sm">
                <TextInput
                  label={t('customers:list.filters.search')}
                  placeholder={t('customers:list.filters.searchPlaceholder')}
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
                  {t('customers:list.filters.apply')}
                </Button>
              </Group>
            </form>
            <Select
              label={t('customers:list.filters.active')}
              data={[
                { value: ALL, label: t('customers:list.filters.activeAll') },
                { value: 'true', label: t('customers:customer.status.active') },
                { value: 'false', label: t('customers:customer.status.inactive') },
              ]}
              value={filters.active === null ? ALL : String(filters.active)}
              allowDeselect={false}
              classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
              styles={INPUT_STYLES}
              onChange={(value) =>
                changeFilters({ active: value === null || value === ALL ? null : value === 'true' })
              }
            />
          </SimpleGrid>

          {source.isReady ? (
            <Text size="sm" c={tokens.colors.muted} data-testid="customers-total">
              {t('customers:list.summaryCount', { count: total })}
            </Text>
          ) : null}
        </Stack>
      </Card>

      <ListStates
        isLoading={source.isPending || isPastLastPage}
        error={list.error}
        onRetry={source.retry}
        isEmpty={customers.length === 0}
        emptyMessage={
          hasFilters
            ? t('customers:list.empty.noMatches')
            : t(`customers:list.empty.${canManage ? 'none' : 'noneViewOnly'}`)
        }
        hasFilters={hasFilters}
        onClearFilters={clearFilters}
      >
        <Stack gap="md">
          <ResponsiveRecords
            records={customers}
            getKey={(customer) => customer.id}
            getTestId={(customer) => `customer-row-${customer.id}`}
            columns={columns}
            actions={rowActions}
            actionsHeader={t('customers:list.actionsHeader')}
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
                  'aria-label': t(`customers:list.pagination.${control}`),
                })}
                getItemProps={(item) => ({
                  'aria-label': t('customers:list.pagination.page', { page: item }),
                })}
                onChange={setPage}
              />
            </Group>
          ) : null}
        </Stack>
      </ListStates>

      {/* Ngoài ListStates, để danh sách lỗi không gỡ hộp đang nhập. */}
      {modal !== null ? (
        <CustomerFormModal
          key={modal.openSeq}
          target={modal}
          conflict={null}
          isSubmitting={record.isSaving}
          submitError={record.submitError}
          onLatestLoaded={() => record.latestLoaded(modal.openSeq)}
          onClose={() => record.close(modal.openSeq)}
          onSubmit={handleSubmit}
        />
      ) : null}
    </Stack>
  );
}
