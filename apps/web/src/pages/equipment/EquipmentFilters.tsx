import { Button, Group, Select, SimpleGrid, Stack, TextInput } from '@mantine/core';
import { IconSearch, IconX } from '@tabler/icons-react';
import type { EquipmentExportQuery } from '@vpm/api-client';
import type { CatalogItemDto, ListEquipmentQuery } from '@vpm/shared';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CustomerPicker } from '../../components/CustomerPicker';
import { customersKeys, useListBranches } from '../../queries/customers';
import { orgKeys, useListStations } from '../../queries/org';
import { slaKeys, useListSlaLevels } from '../../queries/sla';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { SourceError } from '../users/SourceError';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { missingPermissionText } from '../users/user-helpers';
import {
  catalogLabel,
  hasEquipmentFilters,
  textPatchOf,
  withCurrentOption,
  type EquipmentCatalogGroup,
  type EquipmentTextDraft,
  type FilterOption,
} from './equipment-filters';
import type { EquipmentCatalogs } from './useEquipmentCatalogs';

/** Ký tự "@" nằm ngoài `CATALOG_CODE_RE`, nên không mã danh mục nào trùng được với giá trị này. */
const ALL = '@all';
const SEARCHABLE_OVER = 8;
const SELECT_CLASS_NAMES = { input: 'vpm-touch-input', option: 'vpm-touch-control' };
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

const TEXT_FIELDS = ['serial_no', 'terminal_no', 'contract_no'] as const;
const CATALOG_FIELDS = [
  { field: 'equipment_type', group: 'EQUIPMENT_TYPE', searchable: true },
  { field: 'equipment_line', group: 'EQUIPMENT_LINE', searchable: false },
  { field: 'equipment_status', group: 'EQUIPMENT_STATUS', searchable: false },
  { field: 'service_status', group: 'SERVICE_STATUS', searchable: false },
] as const satisfies readonly {
  field: keyof EquipmentExportQuery;
  group: EquipmentCatalogGroup;
  searchable: boolean;
}[];
const BOOLEAN_FIELDS = ['has_sla', 'has_modules'] as const;

export interface EquipmentFiltersProps {
  appliedQuery: Partial<ListEquipmentQuery>;
  textDraft: EquipmentTextDraft;
  onTextDraftChange: (draft: EquipmentTextDraft) => void;
  onApply: (patch: EquipmentExportQuery) => void;
  onClear: () => void;
  catalogs: EquipmentCatalogs;
  sourcesEnabled: boolean;
}

interface SourceSelectProps {
  label: string;
  value: string | null;
  source: { isPending: boolean; isReady: boolean; isFailed: boolean; retry: () => void };
  options: readonly FilterOption[];
  onChange: (value: string | null) => void;
  errorTestId: string;
  /** Lý do ô chưa dùng được dù nguồn ra sao, vd thiếu quyền. Có thì không xét nguồn. */
  lockedReason?: string | undefined;
  hint?: string;
  searchable?: boolean;
}

/** Ô chọn lấy từ một nguồn. Nguồn chưa có hoặc lỗi thì khóa riêng ô này, vẫn giữ giá trị đang lọc. */
function SourceSelect({
  label,
  value,
  source,
  options,
  onChange,
  errorTestId,
  lockedReason,
  hint,
  searchable = false,
}: SourceSelectProps) {
  const { t } = useTranslation('equipment');
  const isUsable = lockedReason === undefined && source.isReady;
  return (
    <Stack gap="xs" style={{ minWidth: 0 }}>
      <Select
        label={label}
        description={lockedReason ?? (source.isPending ? t('equipment:filters.loading') : hint)}
        data={withCurrentOption(
          [{ value: ALL, label: t('equipment:filters.all') }, ...(isUsable ? options : [])],
          value,
          t('equipment:filters.current'),
        )}
        value={value ?? ALL}
        allowDeselect={false}
        searchable={searchable}
        disabled={!isUsable}
        classNames={SELECT_CLASS_NAMES}
        styles={INPUT_STYLES}
        onChange={(next) => onChange(next === null || next === ALL ? null : next)}
      />
      {lockedReason === undefined && source.isFailed ? (
        <SourceError testId={errorTestId} onRetry={source.retry}>
          {t('equipment:filters.sourceError')}
        </SourceError>
      ) : null}
    </Stack>
  );
}

const idValue = (id: number | undefined) => (id === undefined ? null : String(id));
const idPatch = (value: string | null) => (value === null ? undefined : Number(value));

export function EquipmentFilters({
  appliedQuery,
  textDraft,
  onTextDraftChange,
  onApply,
  onClear,
  catalogs,
  sourcesEnabled,
}: EquipmentFiltersProps) {
  const { t, i18n } = useTranslation(['equipment', 'common', 'users']);
  const { me, can } = useSession();
  const userId = me?.id ?? null;
  const canViewCustomers = can('customer.view');
  const canManageSla = can('sla.manage');
  const customerId = appliedQuery.customer_id ?? null;

  const stationsDenied = useDeniedQuery(orgKeys.listStations(userId));
  const stations = toSourceState(
    useListStations(sourcesEnabled && stationsDenied.deniedError === null),
    stationsDenied,
  );
  const branchesDenied = useDeniedQuery(customersKeys.listBranches(userId, customerId));
  const branches = toSourceState(
    useListBranches(
      customerId,
      sourcesEnabled &&
        canViewCustomers &&
        customerId !== null &&
        branchesDenied.deniedError === null,
    ),
    branchesDenied,
  );
  const slaDenied = useDeniedQuery(slaKeys.listSlaLevels(userId));
  const slaLevels = toSourceState(
    useListSlaLevels(sourcesEnabled && canManageSla && slaDenied.deniedError === null),
    slaDenied,
  );

  const inactiveLabel = (label: string, active: boolean) =>
    active ? label : t('equipment:filters.inactive', { label });
  const catalogOptions = (items: readonly CatalogItemDto[] | undefined): FilterOption[] =>
    (items ?? []).map((item) => ({
      value: item.code,
      label: inactiveLabel(catalogLabel([item], item.code, i18n.language), item.active),
    }));
  const namedOptions = (
    items: readonly { id: number; name: string }[] | undefined,
  ): FilterOption[] => (items ?? []).map(({ id, name }) => ({ value: String(id), label: name }));
  const stationOptions = namedOptions(stations.data);
  const branchOptions = namedOptions(branches.data);
  const slaOptions = (slaLevels.data ?? []).map((level): FilterOption => ({
    value: String(level.id),
    label: inactiveLabel(level.name, level.active),
  }));

  // Truy vấn bị tắt vẫn báo đang tải và vẫn trả bản trong cache, nên xét quyền trước nguồn.
  const branchLockedReason = !canViewCustomers
    ? missingPermissionText(t, 'customer.view')
    : customerId === null
      ? t('equipment:filters.branchNeedsCustomer')
      : undefined;
  const slaLockedReason = canManageSla ? undefined : missingPermissionText(t, 'sla.manage');

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onApply(textPatchOf(textDraft));
  };
  const handleCustomerChange = (next: number | null) => {
    // Quay lại khách từng bị từ chối thì phải đọc lại, không hiện lỗi cũ.
    branchesDenied.retry();
    onApply({ customer_id: next ?? undefined });
  };

  const canClear =
    hasEquipmentFilters(appliedQuery) || Object.values(textDraft).some((text) => text !== '');

  return (
    <Stack gap="md">
      <form onSubmit={handleSubmit}>
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md" style={{ alignItems: 'end' }}>
          {TEXT_FIELDS.map((field) => (
            <TextInput
              key={field}
              label={t(`equipment:fields.${field}`)}
              value={textDraft[field]}
              maxLength={200}
              classNames={{ input: 'vpm-touch-input' }}
              styles={INPUT_STYLES}
              onChange={(event) =>
                onTextDraftChange({ ...textDraft, [field]: event.currentTarget.value })
              }
            />
          ))}
          <Group>
            <Button
              type="submit"
              variant="default"
              className="vpm-touch-control"
              leftSection={<IconSearch size={16} aria-hidden="true" />}
            >
              {t('equipment:filters.apply')}
            </Button>
          </Group>
        </SimpleGrid>
      </form>

      <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
        {CATALOG_FIELDS.map(({ field, group, searchable }) => (
          <SourceSelect
            key={field}
            label={t(`equipment:fields.${field}`)}
            value={appliedQuery[field] ?? null}
            source={catalogs[group]}
            options={catalogOptions(catalogs[group].data)}
            searchable={searchable}
            errorTestId={`filter-error-${group}`}
            onChange={(value) => onApply({ [field]: value ?? undefined })}
          />
        ))}
        <SourceSelect
          label={t('equipment:fields.station')}
          value={idValue(appliedQuery.station_id)}
          source={stations}
          options={stationOptions}
          hint={t('equipment:filters.stationHint')}
          searchable={stationOptions.length > SEARCHABLE_OVER}
          errorTestId="filter-error-stations"
          onChange={(value) => onApply({ station_id: idPatch(value) })}
        />
        {/* Ngoài form của ba ô chữ, vì picker có ô tìm riêng. */}
        <CustomerPicker
          value={customerId}
          clearable
          sourcesEnabled={sourcesEnabled}
          labels={{ current: t('equipment:filters.current') }}
          onChange={handleCustomerChange}
        />
        <SourceSelect
          label={t('equipment:fields.branch')}
          value={idValue(appliedQuery.branch_id)}
          source={branches}
          options={branchOptions}
          lockedReason={branchLockedReason}
          searchable={branchOptions.length > SEARCHABLE_OVER}
          errorTestId="filter-error-branches"
          onChange={(value) => onApply({ branch_id: idPatch(value) })}
        />
        <SourceSelect
          label={t('equipment:fields.sla_level')}
          value={idValue(appliedQuery.sla_level_id)}
          source={slaLevels}
          options={slaOptions}
          lockedReason={slaLockedReason}
          errorTestId="filter-error-sla"
          onChange={(value) => onApply({ sla_level_id: idPatch(value) })}
        />
        {BOOLEAN_FIELDS.map((field) => (
          <Select
            key={field}
            label={t(`equipment:filters.${field}`)}
            data={[
              { value: ALL, label: t('equipment:filters.all') },
              { value: 'true', label: t(`equipment:filters.${field}_true`) },
              { value: 'false', label: t(`equipment:filters.${field}_false`) },
            ]}
            value={appliedQuery[field] === undefined ? ALL : String(appliedQuery[field])}
            allowDeselect={false}
            classNames={SELECT_CLASS_NAMES}
            styles={INPUT_STYLES}
            onChange={(value) =>
              onApply({ [field]: value === null || value === ALL ? undefined : value === 'true' })
            }
          />
        ))}
      </SimpleGrid>

      {canClear ? (
        <Group>
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            leftSection={<IconX size={16} aria-hidden="true" />}
            onClick={onClear}
          >
            {t('common:clearFilters')}
          </Button>
        </Group>
      ) : null}
    </Stack>
  );
}
