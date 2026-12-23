import { Button, Card, Group, Pagination, Stack, Text, TextInput, Title } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconEdit, IconPlus, IconSearch } from '@tabler/icons-react';
import type { ContactDto, ListContactsQuery, Page } from '@vpm/shared';
import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ListStates } from '../../components/admin/ListStates';
import {
  ResponsiveRecords,
  type ResponsiveRecordAction,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { ListPreferences } from '../../components/ListPreferences';
import { customersKeys, useContactMutations, useListContacts } from '../../queries/customers';
import { useListCatalog } from '../../queries/org';
import { useListPreferences } from '../../queries/preferences';
import { useSession } from '../../session/useSession';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { useLatestRecord } from '../users/useLatestRecord';
import { useSettledQuery } from '../users/useSettledQuery';
import { formatUserDateTime } from '../users/user-helpers';
import { ContactFormModal, type ContactFormSubmitPayload } from './ContactFormModal';
import { CU02_COLUMNS } from './customer-columns';
import { useRecordModal } from './useRecordModal';
import { SavedNotice } from './WriteFeedback';

const PAGE_SIZE = 50;
const CONTACT_COLUMNS = [
  'gender',
  'title',
  'duty',
  'mobile_phone',
  'office_phone',
  'home_phone',
  'email',
  'updated_at',
] as const;
const CATALOG_GROUP = 'GENDER';
const CATALOG_QUERY = { include_inactive: true } as const;
const NO_FILTERS = {} as const;
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

/** Khối liên hệ của một khách hàng. Màn cha đặt `key` theo khách hàng để đổi thì dựng lại. */
export function ContactsPanel({ customerId }: { customerId: number }) {
  const { t, i18n } = useTranslation(['customers', 'common']);
  const { can } = useSession();
  const isDesktop = useMediaQuery('(min-width: 48em)', false, { getInitialValueInEffect: false });
  const { ready, userId } = useSessionReady({ permission: 'customer.view' });
  const canManage = can('contact.manage');
  const mutations = useContactMutations(customerId);
  const prefs = useListPreferences({
    screenCode: 'CU-02',
    tableKey: 'contacts',
    allowedColumns: CU02_COLUMNS,
    allowedFilters: NO_FILTERS,
  });

  // Từ khóa có thể là tên hay số điện thoại, nên chỉ nằm trong bộ nhớ của khối.
  const [searchDraft, setSearchDraft] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const listQuery = useMemo<Partial<ListContactsQuery>>(
    () => ({ page, page_size: PAGE_SIZE, ...(q !== '' ? { q } : {}) }),
    [page, q],
  );

  const listKey = customersKeys.listContacts(userId, customerId, listQuery);
  const denied = useDeniedQuery(listKey);
  const isDenied = denied.deniedError !== null;
  const contactsQuery = useListContacts(customerId, listQuery, !isDenied);
  const source = toSourceState(contactsQuery, denied);
  const settledList = useSettledQuery<Page<ContactDto>>(listKey);
  const contacts = source.data?.items ?? [];
  const total = source.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const isPastLastPage = source.isReady && page > totalPages;

  // Đúng khóa mà useListCatalog dùng.
  const gendersDenied = useDeniedQuery([
    'org',
    'listCatalog',
    userId,
    CATALOG_GROUP,
    CATALOG_QUERY,
  ]);
  const genders = toSourceState(
    useListCatalog(CATALOG_GROUP, CATALOG_QUERY, ready && gendersDenied.deniedError === null),
    gendersDenied,
  );

  const record = useRecordModal<ContactDto>({
    queryKey: listKey,
    query: contactsQuery,
    isDenied,
    write: mutations,
  });
  const { modal } = record;
  const latest = useLatestRecord<Page<ContactDto>, ContactDto>({
    queryKey: listKey,
    query: contactsQuery,
    pick: (data) =>
      modal?.kind === 'edit' ? data.items.find((item) => item.id === modal.base.id) : undefined,
  });

  // Nguồn của hộp đang mở là đúng trang và từ khóa này, nên chờ đóng hộp rồi mới đổi. GET sau ghi
  // bị tạm dừng hay bị hủy thì tổng đang có là tổng cũ, chưa được lùi theo nó.
  if (isPastLastPage && settledList !== undefined && modal === null) {
    setPage(totalPages);
  }
  const changeList = (nextQ: string, nextPage: number) => {
    if (modal === null) {
      setQ(nextQ);
      setPage(nextPage);
    }
  };
  const handleSearch = (event: FormEvent) => {
    event.preventDefault();
    changeList(searchDraft.trim(), 1);
  };
  const clearSearch = () => {
    setSearchDraft('');
    changeList('', 1);
  };

  const handleSubmit = (payload: ContactFormSubmitPayload) => {
    const targetId = payload.kind === 'edit' ? payload.id : null;
    void record.submit({ openSeq: payload.openSeq, targetId }, (expectedScope) =>
      payload.kind === 'edit'
        ? mutations.update({ contactId: payload.id, input: payload.input, expectedScope })
        : mutations.create({ input: payload.input, expectedScope }),
    );
  };

  const columnOptions = useMemo(
    () =>
      CONTACT_COLUMNS.map((col) => ({ value: col, label: t(`customers:contact.fields.${col}`) })),
    [t],
  );

  const columns = useMemo<ResponsiveRecordColumn<ContactDto>[]>(() => {
    const dash = t('customers:customer.emptyValue');
    const genderLabel = (code: string): string => {
      const item = genders.data?.find((candidate) => candidate.code === code);
      return item === undefined ? code : i18n.language === 'en' ? item.label_en : item.label_vi;
    };
    const renderers: Record<
      (typeof CONTACT_COLUMNS)[number],
      ResponsiveRecordColumn<ContactDto>['render']
    > = {
      gender: (contact) => genderLabel(contact.gender),
      title: (contact) => contact.title ?? dash,
      duty: (contact) => contact.duty ?? dash,
      mobile_phone: (contact) => contact.mobile_phone,
      office_phone: (contact) => contact.office_phone ?? dash,
      home_phone: (contact) => contact.home_phone ?? dash,
      email: (contact) => contact.email ?? dash,
      updated_at: (contact) => formatUserDateTime(contact.updated_at, dash),
    };
    return [
      {
        key: 'name',
        header: t('customers:contact.fields.name'),
        mobile: 'title',
        render: (contact) => contact.name,
      },
      ...CONTACT_COLUMNS.filter((col) => prefs.columns.includes(col)).map(
        (col): ResponsiveRecordColumn<ContactDto> => ({
          key: col,
          header: t(`customers:contact.fields.${col}`),
          mobile: 'meta',
          render: renderers[col],
        }),
      ),
    ];
  }, [t, i18n.language, prefs.columns, genders.data]);

  const rowActions: ResponsiveRecordAction<ContactDto>[] = canManage
    ? [
        {
          key: 'edit',
          label: t('customers:contact.actions.edit'),
          ariaLabel: (contact) =>
            t('customers:contact.actions.editContact', { name: contact.name }),
          icon: <IconEdit size={14} aria-hidden="true" />,
          disabled: () => record.isLocked,
          onClick: (contact) => record.open({ kind: 'edit', base: contact }),
        },
      ]
    : [];

  return (
    <Card
      component="section"
      aria-labelledby="customer-contacts-title"
      data-testid="customer-contacts"
      style={{
        backgroundColor: tokens.colors.surface,
        borderColor: tokens.colors.border,
        scrollMarginTop: `calc(${tokens.components.header.height} + ${tokens.spacing.md})`,
      }}
    >
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
          <Stack gap={4} style={{ minWidth: 0 }}>
            <Title order={2} size="h3" id="customer-contacts-title">
              {t('customers:contact.title')}
            </Title>
            {source.isReady ? (
              <Text size="sm" c={tokens.colors.muted} data-testid="contacts-total">
                {t('customers:contact.summaryCount', { count: total })}
              </Text>
            ) : null}
          </Stack>
          <Group wrap="wrap" gap="xs">
            <ListPreferences
              state={prefs}
              options={columnOptions}
              filters={NO_FILTERS}
              onReset={() => undefined}
            />
            {canManage ? (
              <Button
                type="button"
                className="vpm-touch-control"
                disabled={record.isLocked}
                leftSection={<IconPlus size={16} aria-hidden="true" />}
                onClick={() => record.open({ kind: 'create' })}
              >
                {t('customers:contact.actions.create')}
              </Button>
            ) : null}
          </Group>
        </Group>

        <SavedNotice
          name={record.saved?.name ?? null}
          needsReload={record.needsReload}
          onReload={source.retry}
          onDismiss={record.dismissSaved}
        />

        <form onSubmit={handleSearch}>
          <Group align="flex-end" wrap="wrap" gap="sm">
            <TextInput
              label={t('customers:contact.filters.search')}
              description={t('customers:contact.filters.searchHint')}
              placeholder={t('customers:contact.filters.searchPlaceholder')}
              value={searchDraft}
              maxLength={200}
              autoComplete="off"
              style={{ flex: '1 1 200px', minWidth: 0, maxWidth: 480 }}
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
              {t('customers:contact.filters.apply')}
            </Button>
          </Group>
        </form>

        <ListStates
          isLoading={source.isPending || isPastLastPage}
          error={denied.deniedError ?? contactsQuery.error}
          onRetry={source.retry}
          isEmpty={contacts.length === 0}
          emptyMessage={
            q !== ''
              ? t('customers:contact.empty.noMatches')
              : t(`customers:contact.empty.${canManage ? 'none' : 'noneViewOnly'}`)
          }
          hasFilters={q !== ''}
          onClearFilters={clearSearch}
        >
          <Stack gap="md">
            <ResponsiveRecords
              records={contacts}
              getKey={(contact) => contact.id}
              getTestId={(contact) => `contact-row-${contact.id}`}
              columns={columns}
              actions={rowActions}
              actionsHeader={t('customers:contact.actionsHeader')}
              minTableWidth={1080}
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
                  onChange={(next) => changeList(q, next)}
                />
              </Group>
            ) : null}
          </Stack>
        </ListStates>
      </Stack>

      {/* Ngoài ListStates, để danh sách lỗi không gỡ hộp đang nhập. */}
      {modal !== null ? (
        <ContactFormModal
          key={modal.openSeq}
          target={modal}
          genders={genders}
          conflict={record.hasConflict ? latest : null}
          isSubmitting={record.isSaving}
          submitError={record.submitError}
          onLatestLoaded={() => record.latestLoaded(modal.openSeq)}
          onClose={() => record.close(modal.openSeq)}
          onSubmit={handleSubmit}
        />
      ) : null}
    </Card>
  );
}
