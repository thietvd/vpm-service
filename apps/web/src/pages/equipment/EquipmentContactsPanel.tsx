import { Button, Group } from '@mantine/core';
import { IconUsers } from '@tabler/icons-react';
import type { ContactDto, EquipmentDetailDto } from '@vpm/shared';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ResponsiveRecords,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { EmptyState } from '../../components/EmptyState';
import { ListPreferences } from '../../components/ListPreferences';
import { useListPreferences } from '../../queries/preferences';
import { useSession } from '../../session/useSession';
import { EQ02_COLUMNS, EQ02_CONTACT_COLUMNS } from './equipment-detail-columns';
import { EquipmentPanelCard } from './EquipmentInfoPanels';

const NO_FILTERS = {} as const;

export interface EquipmentContactsPanelProps {
  equipment: EquipmentDetailDto;
  isLocked: boolean;
  onManage: () => void;
}

/** Liên hệ nằm sẵn trong chi tiết máy. Hộp gắn liên hệ do trang giữ, để lỗi nền không gỡ nháp. */
export function EquipmentContactsPanel({
  equipment,
  isLocked,
  onManage,
}: EquipmentContactsPanelProps) {
  const { t } = useTranslation(['equipment-detail', 'equipment', 'customers']);
  const { can } = useSession();
  const prefs = useListPreferences({
    screenCode: 'EQ-02',
    tableKey: 'contacts',
    allowedColumns: EQ02_COLUMNS,
    allowedFilters: NO_FILTERS,
  });

  const columnOptions = useMemo(
    () =>
      EQ02_CONTACT_COLUMNS.map((column) => ({
        value: column,
        label: t(`customers:contact.fields.${column}`),
      })),
    [t],
  );
  const columns = useMemo<ResponsiveRecordColumn<ContactDto>[]>(
    () => [
      {
        key: 'name',
        header: t('customers:contact.fields.name'),
        mobile: 'title',
        render: (contact) => contact.name,
      },
      ...EQ02_CONTACT_COLUMNS.filter((column) => prefs.columns.includes(column)).map(
        (column): ResponsiveRecordColumn<ContactDto> => ({
          key: column,
          header: t(`customers:contact.fields.${column}`),
          mobile: 'meta',
          render: (contact) =>
            contact[column === 'title' ? 'duty' : column === 'duty' ? 'title' : column] ??
            t('equipment:emptyValue'),
        }),
      ),
    ],
    [t, prefs.columns],
  );

  return (
    <EquipmentPanelCard
      testId="equipment-contacts"
      title={t('equipment-detail:contacts.title')}
      actions={
        <Group wrap="wrap" gap="xs">
          <ListPreferences
            state={prefs}
            options={columnOptions}
            filters={NO_FILTERS}
            onReset={() => undefined}
          />
          {can('contact.manage') ? (
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              disabled={isLocked}
              leftSection={<IconUsers size={16} aria-hidden="true" />}
              onClick={onManage}
            >
              {t('equipment-detail:contacts.manage')}
            </Button>
          ) : null}
        </Group>
      }
    >
      {equipment.contacts.length === 0 ? (
        <EmptyState message={t('equipment-detail:contacts.empty')} />
      ) : (
        <ResponsiveRecords
          records={equipment.contacts}
          getKey={(contact) => contact.id}
          getTestId={(contact) => `equipment-contact-${contact.id}`}
          columns={columns}
          minTableWidth={880}
        />
      )}
    </EquipmentPanelCard>
  );
}
