import { Button, Group, Pagination, Radio, Stack, Text, TextInput } from '@mantine/core';
import { IconSearch, IconX } from '@tabler/icons-react';
import type { QueryClient } from '@tanstack/react-query';
import type { EquipmentListItemDto, ListEquipmentQuery, Page } from '@vpm/shared';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { ListStates } from '../../components/admin/ListStates';
import {
  ResponsiveRecords,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { equipmentKeys, useListEquipment } from '../../queries/equipment';
import { translateApiError } from '../../i18n/api-error';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { CHOICE_STYLES } from '../sla/EffectiveFromField';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { missingPermissionText } from '../users/user-helpers';

const PAGE_SIZE = 20;
const MODES = ['terminal_no', 'serial_no'] as const;
type SearchMode = (typeof MODES)[number];
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

/** Phần của máy đủ để nhận ra máy đang chọn. */
export interface PickedEquipment {
  id: number;
  serial_no: string;
  terminal_no: string | null;
  station: { name: string };
}

interface SubmittedSearch {
  mode: SearchMode;
  text: string;
  page: number;
}

/** Xóa mọi kết quả tìm máy của người dùng khỏi cache, khi có máy họ không còn được thấy. */
export function dropEquipmentSearches(queryClient: QueryClient, userId: number | null): void {
  // Bỏ phần tham số tìm thì khóa còn lại là tiền tố chung.
  queryClient.removeQueries({ queryKey: equipmentKeys.listEquipment(userId).slice(0, 3) });
}

/**
 * Tìm máy trong đúng khách hàng của thư. Tách khỏi phần hiển thị vì hộp sửa cũng cần biết GET có bị
 * từ chối không, để quyết định gửi máy nào.
 */
export function useEquipmentSearch(customerId: number | null, terminalNo: string | null) {
  const { me } = useSession();
  const [mode, setMode] = useState<SearchMode>('terminal_no');
  const [text, setText] = useState(terminalNo ?? '');
  const [submitted, setSubmitted] = useState<SubmittedSearch | null>(
    terminalNo ? { mode: 'terminal_no', text: terminalNo, page: 1 } : null,
  );

  const canSearch = customerId !== null;
  const query: Partial<ListEquipmentQuery> =
    submitted === null || customerId === null
      ? {}
      : {
          customer_id: customerId,
          [submitted.mode]: submitted.text,
          page: submitted.page,
          page_size: PAGE_SIZE,
        };
  const denied = useDeniedQuery(equipmentKeys.listEquipment(me?.id ?? null, query));
  const [wasDenied, setWasDenied] = useState(false);
  // Bị từ chối một lần thì khóa tới khi đóng hộp, như thiếu quyền.
  if (denied.deniedError !== null && !wasDenied) {
    setWasDenied(true);
  }
  const isDenied = wasDenied || denied.deniedError !== null;
  const listQuery = useListEquipment(query, submitted !== null && canSearch && !isDenied);

  const search = () => {
    const next = { mode, text: text.trim(), page: 1 };
    if (next.text === '' || !canSearch) {
      return;
    }
    if (submitted?.mode === next.mode && submitted.text === next.text && submitted.page === 1) {
      void listQuery.refetch();
    } else {
      setSubmitted(next);
    }
  };

  return {
    mode,
    setMode,
    text,
    setText,
    search,
    submitted,
    openPage: (page: number) => setSubmitted((prev) => (prev === null ? prev : { ...prev, page })),
    canSearch,
    /** Xem và chọn được máy. */
    isAllowed: (me?.permissions.includes('equipment.view') ?? false) && !isDenied,
    source: toSourceState<Page<EquipmentListItemDto>>(listQuery, denied),
    error: listQuery.error,
  };
}

export interface EmailEquipmentPickerProps {
  search: ReturnType<typeof useEquipmentSearch>;
  picked: PickedEquipment | null;
  /** Mã máy hệ thống đọc từ thư, đã thành câu. `null` khi thư chưa được đọc. */
  readText: string | null;
  isLocked: boolean;
  error: string | null;
  onPick: (equipment: PickedEquipment | null) => void;
}

export function EmailEquipmentPicker({
  search,
  picked,
  readText,
  isLocked,
  error,
  onPick,
}: EmailEquipmentPickerProps) {
  const { t } = useTranslation(['mailbox', 'users', 'common', 'errors']);
  const labelId = useId();
  const hintId = useId();
  const errorId = useId();
  const { source, submitted, isAllowed, canSearch } = search;
  const dash = t('mailbox:emptyValue');
  const isSearchLocked = isLocked || !canSearch;

  const columns: ResponsiveRecordColumn<EquipmentListItemDto>[] = [
    {
      key: 'serial_no',
      header: t('mailbox:detail.equipment.serial_no'),
      mobile: 'title',
      render: (item) => item.serial_no,
    },
    {
      key: 'terminal_no',
      header: t('mailbox:detail.equipment.terminal_no'),
      mobile: 'meta',
      render: (item) => item.terminal_no ?? dash,
    },
    {
      key: 'type',
      header: t('mailbox:actions.edit.equipment.type'),
      mobile: 'meta',
      render: (item) => item.equipment_type,
    },
    {
      key: 'branch',
      header: t('mailbox:actions.edit.equipment.branch'),
      mobile: 'meta',
      render: ({ branch }) =>
        branch === null ? (
          dash
        ) : (
          // Dùng `span` vì trên điện thoại ô nằm trong thẻ `p`.
          <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span>{branch.name}</span>
            {branch.address ? (
              <Text component="span" size="xs" c={tokens.colors.muted}>
                {branch.address}
              </Text>
            ) : null}
          </span>
        ),
    },
    {
      key: 'station',
      header: t('mailbox:detail.equipment.station'),
      mobile: 'meta',
      render: (item) => item.station.name,
    },
  ];

  const devices = source.data?.items ?? [];
  const totalPages = Math.max(1, Math.ceil((source.data?.total ?? 0) / PAGE_SIZE));

  return (
    <Stack
      gap="sm"
      role="group"
      data-testid="email-equipment-picker"
      aria-labelledby={labelId}
      aria-describedby={error === null ? hintId : `${hintId} ${errorId}`}
    >
      <Stack gap={2}>
        <Text id={labelId} fw={tokens.typography['label-md'].fontWeight}>
          {t('mailbox:actions.edit.equipment.label')}
        </Text>
        <Text id={hintId} size="sm" c={tokens.colors.muted}>
          {readText ?? t('mailbox:actions.edit.equipment.hint')}
        </Text>
      </Stack>

      <Group justify="space-between" align="center" wrap="wrap" gap="sm">
        <Text data-testid="picked-equipment" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {picked === null
            ? t('mailbox:actions.edit.equipment.nonePicked')
            : t('mailbox:actions.edit.equipment.picked', {
                serial: picked.serial_no,
                terminal: picked.terminal_no ?? dash,
                station: picked.station.name,
              })}
        </Text>
        {picked !== null && isAllowed ? (
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            disabled={isLocked}
            leftSection={<IconX size={16} aria-hidden="true" />}
            onClick={() => onPick(null)}
          >
            {t('mailbox:actions.edit.equipment.clear')}
          </Button>
        ) : null}
      </Group>
      {error !== null ? (
        <Text id={errorId} size="sm" c={tokens.colors.danger} role="alert">
          {error}
        </Text>
      ) : null}

      {!isAllowed ? (
        <Text size="sm">
          {picked === null
            ? missingPermissionText(t, 'equipment.view')
            : t('mailbox:actions.edit.equipment.kept')}
        </Text>
      ) : (
        <>
          <Radio.Group
            label={t('mailbox:actions.edit.equipment.searchBy')}
            value={search.mode}
            onChange={(value) => {
              const next = MODES.find((item) => item === value);
              if (next !== undefined) {
                search.setMode(next);
              }
            }}
          >
            <Group gap="lg" wrap="wrap">
              {MODES.map((item) => (
                <Radio
                  key={item}
                  value={item}
                  label={t(`mailbox:actions.edit.equipment.modes.${item}`)}
                  disabled={isSearchLocked}
                  styles={CHOICE_STYLES}
                />
              ))}
            </Group>
          </Radio.Group>
          {/* Hộp sửa đã là một biểu mẫu, nên ở đây tự nhận phím Enter thay vì lồng `form`. */}
          <Group align="flex-end" wrap="wrap" gap="sm">
            <TextInput
              label={t('mailbox:actions.edit.equipment.search')}
              value={search.text}
              maxLength={200}
              disabled={isSearchLocked}
              style={{ flex: '1 1 200px', minWidth: 0 }}
              classNames={{ input: 'vpm-touch-input' }}
              styles={INPUT_STYLES}
              onChange={(event) => search.setText(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  search.search();
                }
              }}
            />
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              disabled={isSearchLocked || search.text.trim() === ''}
              leftSection={<IconSearch size={16} aria-hidden="true" />}
              onClick={search.search}
            >
              {t('mailbox:actions.edit.equipment.submit')}
            </Button>
          </Group>

          {submitted === null || !canSearch ? null : isLocked && source.isFailed ? (
            // Khung chung luôn có nút thử lại, mà hộp đang khóa thì không được còn nút nào.
            <AdminAlert variant="danger">{translateApiError(t, search.error)}</AdminAlert>
          ) : (
            <ListStates
              isLoading={source.isPending}
              error={source.isFailed ? search.error : null}
              onRetry={source.retry}
              isEmpty={devices.length === 0}
              emptyMessage={t('mailbox:actions.edit.equipment.empty')}
              loadingRows={2}
            >
              <Stack gap="sm">
                <ResponsiveRecords
                  records={devices}
                  getKey={(item) => item.id}
                  getTestId={(item) => `picker-row-${item.id}`}
                  columns={columns}
                  actions={[
                    {
                      key: 'pick',
                      label: t('mailbox:actions.edit.equipment.pick'),
                      ariaLabel: (item) =>
                        t(
                          `mailbox:actions.edit.equipment.${item.id === picked?.id ? 'pickedDevice' : 'pickDevice'}`,
                          { serial: item.serial_no },
                        ),
                      disabled: (item) => isLocked || item.id === picked?.id,
                      onClick: ({ id, serial_no, terminal_no, station }) =>
                        onPick({ id, serial_no, terminal_no, station }),
                    },
                  ]}
                  actionsHeader={t('mailbox:list.actionsHeader')}
                />
                {totalPages > 1 ? (
                  <Pagination
                    total={totalPages}
                    value={submitted.page}
                    siblings={0}
                    disabled={isLocked}
                    classNames={{ control: 'vpm-touch-control' }}
                    getControlProps={(control) => ({
                      'aria-label': t(`mailbox:list.pagination.${control}`),
                    })}
                    getItemProps={(item) => ({
                      'aria-label': t('mailbox:list.pagination.page', { page: item }),
                    })}
                    onChange={search.openPage}
                  />
                ) : null}
              </Stack>
            </ListStates>
          )}
        </>
      )}
    </Stack>
  );
}
