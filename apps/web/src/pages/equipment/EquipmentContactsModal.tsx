import { Box, Button, Group, Pagination, Stack, Text, TextInput } from '@mantine/core';
import { IconPlus, IconSearch, IconTrash } from '@tabler/icons-react';
import type {
  ContactDto,
  EquipmentDetailDto,
  ListContactsQuery,
  Page,
  UpdateEquipmentContactsInput,
} from '@vpm/shared';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { ListStates } from '../../components/admin/ListStates';
import { translateApiError } from '../../i18n/api-error';
import { customersKeys, useListContacts } from '../../queries/customers';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import type { RecordModalTarget } from '../customers/useRecordModal';
import { ConflictAlert } from '../customers/WriteFeedback';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import type { LatestRecord } from '../users/useLatestRecord';
import { useSettledQuery } from '../users/useSettledQuery';
import { missingPermissionText } from '../users/user-helpers';
import { buildContactsInput } from './equipment-form';

const PAGE_SIZE = 50;
/** Bằng giới hạn `contact_ids` của `updateEquipmentContactsSchema`. */
const MAX_CONTACTS = 200;
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };
const WRAPPABLE_STYLE = { overflowWrap: 'anywhere' } as const;

export interface EquipmentContactsSubmitPayload {
  openSeq: number;
  /** Bản gốc của hộp lúc gửi, không phải bản đang có trong cache. */
  base: EquipmentDetailDto;
  input: UpdateEquipmentContactsInput;
}

export interface EquipmentContactsModalProps {
  target: Extract<RecordModalTarget<EquipmentDetailDto>, { kind: 'edit' }>;
  /** Khác `null` khi máy chủ đã báo liên hệ hoặc khách của máy vừa đổi. */
  conflict: (LatestRecord<EquipmentDetailDto> & { reload: () => void }) | null;
  isSubmitting: boolean;
  submitError: unknown;
  onLatestLoaded: () => void;
  onClose: () => void;
  onSubmit: (payload: EquipmentContactsSubmitPayload) => void;
}

interface FormState {
  base: EquipmentDetailDto;
  /** Giữ cả bản ghi, để sang trang hay tìm lại vẫn hiện được tên người đã chọn. */
  selected: ReadonlyMap<number, ContactDto>;
}

/** Từ khóa có thể là tên hay số điện thoại, nên chỉ nằm trong bộ nhớ của hộp. */
interface SearchState {
  draft: string;
  q: string;
  page: number;
}

const formOf = (base: EquipmentDetailDto): FormState => ({
  base,
  selected: new Map(base.contacts.map((contact) => [contact.id, contact])),
});
const EMPTY_SEARCH: SearchState = { draft: '', q: '', page: 1 };

interface ContactRowProps {
  contact: ContactDto;
  testId: string;
  action: ReactNode;
}

function ContactRow({ contact, testId, action }: ContactRowProps) {
  const { t } = useTranslation('customers');
  const details = (['mobile_phone', 'title'] as const).flatMap((field) =>
    contact[field] === null ? [] : [`${t(`customers:contact.fields.${field}`)}: ${contact[field]}`],
  );
  return (
    <Group
      justify="space-between"
      align="center"
      wrap="nowrap"
      gap="sm"
      py="xs"
      data-testid={testId}
      style={{ borderBottom: `1px solid ${tokens.colors.border}` }}
    >
      <Stack gap={0} style={{ minWidth: 0 }}>
        <Text fw={600} style={WRAPPABLE_STYLE}>
          {contact.name}
        </Text>
        <Text size="sm" c={tokens.colors.muted} style={WRAPPABLE_STYLE}>
          {details.join(' · ')}
        </Text>
      </Stack>
      {action}
    </Group>
  );
}

export function EquipmentContactsModal({
  target,
  conflict,
  isSubmitting,
  submitError,
  onLatestLoaded,
  onClose,
  onSubmit,
}: EquipmentContactsModalProps) {
  const { t } = useTranslation(['equipment-form', 'customers', 'common', 'users', 'errors']);
  const { me, can } = useSession();
  const userId = me?.id ?? null;
  const canViewCustomers = can('customer.view');

  const [form, setForm] = useState<FormState>(() => formOf(target.base));
  const [search, setSearch] = useState<SearchState>(EMPTY_SEARCH);
  const { base, selected } = form;
  const { q, page } = search;
  const isFull = selected.size >= MAX_CONTACTS;

  // Tìm theo khách của bản gốc: khách của máy có thể vừa đổi ở nơi khác.
  const customerId = base.customer_id;
  const listQuery = useMemo<Partial<ListContactsQuery>>(
    () => ({ page, page_size: PAGE_SIZE, ...(q !== '' ? { q } : {}) }),
    [page, q],
  );
  const listKey = customersKeys.listContacts(userId, customerId, listQuery);
  const denied = useDeniedQuery(listKey);
  const contactsQuery = useListContacts(customerId, listQuery, denied.deniedError === null);
  const source = toSourceState(contactsQuery, denied);
  const settledList = useSettledQuery<Page<ContactDto>>(listKey);
  const contacts = source.data?.items ?? [];
  const totalPages = Math.max(1, Math.ceil((source.data?.total ?? 0) / PAGE_SIZE));
  const isPastLastPage = source.isReady && page > totalPages;
  if (isPastLastPage && settledList !== undefined) {
    setSearch((prev) => ({ ...prev, page: totalPages }));
  }

  const applySearch = () => setSearch((prev) => ({ ...prev, q: prev.draft.trim(), page: 1 }));
  const addContact = (contact: ContactDto) =>
    // Hai lần bấm có thể tới trước khi nút kịp khóa, nên kiểm lại trên bản mới nhất.
    setForm((prev) =>
      prev.selected.has(contact.id) || prev.selected.size >= MAX_CONTACTS
        ? prev
        : { ...prev, selected: new Map(prev.selected).set(contact.id, contact) },
    );
  const removeContact = (id: number) =>
    setForm((prev) => ({
      ...prev,
      selected: new Map([...prev.selected].filter(([key]) => key !== id)),
    }));

  /** Các nút của `ListStates` không khóa được khi đang gửi, nên chặn ở việc chúng gọi. */
  const unlessSubmitting = (action: () => void) => () => {
    if (!isSubmitting) {
      action();
    }
  };

  const loadLatest = (record: EquipmentDetailDto) => {
    setForm(formOf(record));
    setSearch(EMPTY_SEARCH);
    onLatestLoaded();
  };
  const handleSubmit = () =>
    onSubmit({
      openSeq: target.openSeq,
      base,
      input: buildContactsInput([...selected.keys()], base),
    });

  return (
    <FormModalShell
      opened
      title={t('equipment-form:contacts.title')}
      isSubmitting={isSubmitting}
      submitLabel={t(`customers:sync.${isSubmitting ? 'saving' : 'save'}`)}
      cancelLabel={conflict?.status === 'missing' ? t('common:close') : t('customers:sync.cancel')}
      submitDisabled={conflict !== null}
      generalError={
        conflict === null && submitError !== null ? translateApiError(t, submitError) : null
      }
      size="lg"
      onClose={onClose}
      onSubmit={handleSubmit}
    >
      {conflict !== null ? (
        // Ở điện thoại thân hộp là cột flex, để trần thì khối cảnh báo bị ép còn một dòng.
        <Box style={{ flexShrink: 0 }}>
          <ConflictAlert latest={conflict} onLoad={loadLatest} />
        </Box>
      ) : null}

      <Stack gap="xs">
        <Text fw={600}>{t('equipment-form:contacts.selected', { count: selected.size })}</Text>
        {selected.size === 0 ? (
          <Text c={tokens.colors.muted}>{t('equipment-form:contacts.selectedEmpty')}</Text>
        ) : null}
        {[...selected.values()].map((contact) => (
          <ContactRow
            key={contact.id}
            contact={contact}
            testId={`contact-selected-${contact.id}`}
            action={
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                style={{ flexShrink: 0 }}
                disabled={isSubmitting}
                leftSection={<IconTrash size={16} aria-hidden="true" />}
                aria-label={t('equipment-form:contacts.removeContact', { name: contact.name })}
                onClick={() => removeContact(contact.id)}
              >
                {t('equipment-form:contacts.remove')}
              </Button>
            }
          />
        ))}
        {isFull ? (
          <AdminAlert variant="warning">
            {t('equipment-form:contacts.limit', { max: MAX_CONTACTS })}
          </AdminAlert>
        ) : null}
      </Stack>

      {canViewCustomers ? (
        <Stack gap="md">
          <Group align="flex-end" wrap="wrap" gap="sm">
            <TextInput
              label={t('customers:contact.filters.search')}
              description={t('customers:contact.filters.searchHint')}
              placeholder={t('customers:contact.filters.searchPlaceholder')}
              value={search.draft}
              maxLength={200}
              disabled={isSubmitting}
              autoComplete="off"
              style={{ flex: '1 1 200px', minWidth: 0 }}
              classNames={{ input: 'vpm-touch-input' }}
              styles={INPUT_STYLES}
              onChange={(event) => {
                const { value } = event.currentTarget;
                setSearch((prev) => ({ ...prev, draft: value }));
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  // Ô này nằm trong biểu mẫu của hộp, Enter không được lưu hộp.
                  event.preventDefault();
                  applySearch();
                }
              }}
            />
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              disabled={isSubmitting}
              leftSection={<IconSearch size={16} aria-hidden="true" />}
              onClick={applySearch}
            >
              {t('customers:contact.filters.apply')}
            </Button>
          </Group>

          <ListStates
            isLoading={source.isPending || isPastLastPage}
            error={denied.deniedError ?? contactsQuery.error}
            onRetry={unlessSubmitting(source.retry)}
            isEmpty={contacts.length === 0}
            emptyMessage={
              q !== ''
                ? t('customers:contact.empty.noMatches')
                : t('equipment-form:contacts.customerEmpty')
            }
            hasFilters={q !== ''}
            onClearFilters={unlessSubmitting(() => setSearch(EMPTY_SEARCH))}
          >
            <Stack gap="md">
              <Stack gap="xs">
                {contacts.map((contact) => {
                  const isSelected = selected.has(contact.id);
                  return (
                    <ContactRow
                      key={contact.id}
                      contact={contact}
                      testId={`contact-option-${contact.id}`}
                      action={
                        <Button
                          type="button"
                          variant="default"
                          className="vpm-touch-control"
                          style={{ flexShrink: 0 }}
                          disabled={isSubmitting || isSelected || isFull}
                          leftSection={
                            isSelected ? undefined : <IconPlus size={16} aria-hidden="true" />
                          }
                          aria-label={
                            isSelected
                              ? undefined
                              : t('equipment-form:contacts.addContact', { name: contact.name })
                          }
                          onClick={() => addContact(contact)}
                        >
                          {t(`equipment-form:contacts.${isSelected ? 'added' : 'add'}`)}
                        </Button>
                      }
                    />
                  );
                })}
              </Stack>
              {totalPages > 1 ? (
                <Pagination
                  total={totalPages}
                  value={page}
                  siblings={0}
                  disabled={isSubmitting}
                  classNames={{ control: 'vpm-touch-control' }}
                  getControlProps={(control) => ({
                    type: 'button',
                    'aria-label': t(`customers:list.pagination.${control}`),
                  })}
                  getItemProps={(item) => ({
                    type: 'button',
                    'aria-label': t('customers:list.pagination.page', { page: item }),
                  })}
                  onChange={(next) => setSearch((prev) => ({ ...prev, page: next }))}
                />
              ) : null}
            </Stack>
          </ListStates>
        </Stack>
      ) : (
        <Text c={tokens.colors.muted}>{missingPermissionText(t, 'customer.view')}</Text>
      )}
    </FormModalShell>
  );
}
