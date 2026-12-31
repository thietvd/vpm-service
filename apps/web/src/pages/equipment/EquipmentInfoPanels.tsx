import { Button, Card, Group, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { IconEye } from '@tabler/icons-react';
import type { CatalogItemDto, EquipmentDetailDto } from '@vpm/shared';
import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { tokens } from '../../theme/tokens.gen';
import type { SourceState } from '../users/useDeniedQuery';
import { formatUserDateTime } from '../users/user-helpers';
import { catalogLabel, formatDateOnly } from './equipment-filters';
import type { EquipmentCatalogs } from './useEquipmentCatalogs';

export interface EquipmentPanelCardProps {
  testId: string;
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}

/** Khung chung của bảy khối EQ-02. */
export function EquipmentPanelCard({ testId, title, actions, children }: EquipmentPanelCardProps) {
  const titleId = useId();
  return (
    <Card
      component="section"
      aria-labelledby={titleId}
      data-testid={testId}
      style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
    >
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
          <Title order={2} size="h3" id={titleId}>
            {title}
          </Title>
          {actions}
        </Group>
        {children}
      </Stack>
    </Card>
  );
}

/** Mỗi mục là nhãn và giá trị. Nhãn trong một khối không trùng nhau. */
export type EquipmentFact = readonly [label: string, value: string];

export function EquipmentFacts({ facts }: { facts: readonly EquipmentFact[] }) {
  return (
    <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="md">
      {facts.map(([label, value]) => (
        <Stack key={label} gap={2} style={{ minWidth: 0 }}>
          <Text size="sm" c={tokens.colors.muted}>
            {label}
          </Text>
          <Text style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{value}</Text>
        </Stack>
      ))}
    </SimpleGrid>
  );
}

export interface EquipmentPanelProps {
  equipment: EquipmentDetailDto;
  catalogs: EquipmentCatalogs;
  os: SourceState<CatalogItemDto[]>;
}

export interface EquipmentBasicPanelProps extends EquipmentPanelProps {
  /** Sai thì không dựng gì về BIOS. Không suy từ `has_bios_password`: DTO trả cờ này cho mọi người. */
  showBios: boolean;
  onReadBios: () => void;
}

export function EquipmentBasicPanel({
  equipment,
  catalogs,
  os,
  showBios,
  onReadBios,
}: EquipmentBasicPanelProps) {
  const { t, i18n } = useTranslation(['equipment-detail', 'equipment', 'equipment-form']);
  const dash = t('equipment:emptyValue');
  const labelOf = (source: SourceState<CatalogItemDto[]>, code: string | null, empty = dash) =>
    code === null ? empty : catalogLabel(source.data, code, i18n.language);

  const facts: EquipmentFact[] = [
    [t('equipment-form:fields.serial_no'), equipment.serial_no],
    [t('equipment-form:fields.terminal_no'), equipment.terminal_no ?? dash],
    [
      t('equipment-form:fields.equipment_type'),
      labelOf(catalogs.EQUIPMENT_TYPE, equipment.equipment_type),
    ],
    [
      t('equipment:fields.equipment_line'),
      labelOf(catalogs.EQUIPMENT_LINE, equipment.equipment_line),
    ],
    [t('equipment-form:fields.model'), equipment.model ?? dash],
    [t('equipment-form:fields.manufacturer'), equipment.manufacturer ?? dash],
    [t('equipment-form:fields.distributor'), equipment.distributor ?? dash],
    [t('equipment-form:fields.customer_id'), equipment.customer.name],
    [t('equipment-form:fields.branch_id'), equipment.branch?.name ?? dash],
    [t('equipment-form:fields.station_id'), equipment.station.name],
    [
      t('equipment-form:fields.equipment_status'),
      labelOf(
        catalogs.EQUIPMENT_STATUS,
        equipment.equipment_status,
        t('equipment-detail:noStatus'),
      ),
    ],
    [
      t('equipment-form:fields.service_status'),
      labelOf(catalogs.SERVICE_STATUS, equipment.service_status),
    ],
    [
      t('equipment-form:fields.sla_level_id'),
      equipment.sla_level?.name ?? t('equipment-form:noSla'),
    ],
    [t('equipment-form:fields.contract_no'), equipment.contract_no ?? dash],
    [t('equipment-form:fields.software_version'), equipment.firmware_version ?? dash],
    [t('equipment-form:fields.firmware_version'), equipment.software_version ?? dash],
    [t('equipment-form:fields.os'), labelOf(os, equipment.os)],
    [t('equipment-form:fields.os_version'), equipment.os_version ?? dash],
    [t('equipment:fields.module_count'), String(equipment.module_count)],
    [t('equipment-form:fields.note'), equipment.note ?? dash],
    [t('equipment:fields.updated_at'), formatUserDateTime(equipment.updated_at, dash)],
  ];
  if (showBios) {
    facts.push([
      t('equipment-form:fields.bios_password'),
      t(`equipment-detail:bios.state.${equipment.has_bios_password ? 'set' : 'unset'}`),
    ]);
  }

  return (
    <EquipmentPanelCard
      testId="equipment-basic"
      title={t('equipment-detail:basic.title')}
      actions={
        showBios ? (
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            leftSection={<IconEye size={16} aria-hidden="true" />}
            onClick={onReadBios}
          >
            {t('equipment-detail:bios.view')}
          </Button>
        ) : null
      }
    >
      <EquipmentFacts facts={facts} />
    </EquipmentPanelCard>
  );
}

const INSTALL_DATE_FIELDS = [
  'install_date',
  'service_date',
  'relocation_date',
  'manufacture_date',
  'ship_date',
] as const;

export function EquipmentInstallPanel({ equipment }: { equipment: EquipmentDetailDto }) {
  const { t } = useTranslation(['equipment-detail', 'equipment', 'equipment-form']);
  const dash = t('equipment:emptyValue');
  const { warranty_start: start, warranty_end: end } = equipment;

  return (
    <EquipmentPanelCard testId="equipment-install" title={t('equipment-detail:install.title')}>
      <EquipmentFacts
        facts={[
          ...INSTALL_DATE_FIELDS.map((field): EquipmentFact => [
            t(`equipment-form:fields.${field}`),
            formatDateOnly(
              equipment[
                field === 'install_date'
                  ? 'service_date'
                  : field === 'service_date'
                    ? 'install_date'
                    : field
              ],
              dash,
            ),
          ]),
          [
            t('equipment:fields.warranty'),
            start === null && end === null
              ? dash
              : t('equipment:lookup.warrantyRange', {
                  start: formatDateOnly(start, dash),
                  end: formatDateOnly(end, dash),
                }),
          ],
        ]}
      />
    </EquipmentPanelCard>
  );
}
