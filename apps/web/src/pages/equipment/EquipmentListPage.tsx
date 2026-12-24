import { Card, Group, Pagination, Stack, Text, Title } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import type { EquipmentExportQuery } from '@vpm/api-client';
import type { EquipmentListItemDto, ListEquipmentQuery, Page } from '@vpm/shared';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ListStates } from '../../components/admin/ListStates';
import {
  ResponsiveRecords,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { ListPreferences } from '../../components/ListPreferences';
import { equipmentKeys, useListEquipment } from '../../queries/equipment';
import { useListPreferences, useListView } from '../../queries/preferences';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery, type SourceState } from '../users/useDeniedQuery';
import { formatUserDateTime } from '../users/user-helpers';
import {
  applyEquipmentFilters,
  buildEq01Filters,
  catalogLabel,
  EMPTY_TEXT_DRAFT,
  EQ01_COLUMNS,
  EQUIPMENT_CATALOG_GROUPS,
  EQUIPMENT_PAGE_SIZE,
  formatDateOnly,
  hasEquipmentFilters,
  initialEquipmentQuery,
  pickPreferenceFilters,
  textDraftOf,
  type Eq01Column,
  type EquipmentTextDraft,
} from './equipment-filters';
import { EquipmentFilters } from './EquipmentFilters';
import { EquipmentLookup } from './EquipmentLookup';
import { useEquipmentCatalogs } from './useEquipmentCatalogs';

/** Danh sách khi chưa biết phải lọc gì: như đang tải, không hiện bản hay lỗi có sẵn trong cache. */
const FILTERS_PENDING = {
  source: {
    data: undefined,
    isPending: true,
    isReady: false,
    isFailed: false,
    retry: () => undefined,
  } satisfies SourceState<Page<EquipmentListItemDto>>,
  error: null,
} as const;

export function EquipmentListPage() {
  const { t, i18n } = useTranslation(['equipment', 'common']);
  const language = i18n.language;
  const isDesktop = useMediaQuery('(min-width: 48em)', false, { getInitialValueInEffect: false });
  const { ready: sessionReady, userId } = useSessionReady({ permission: 'equipment.view' });

  // Lọc và trang nằm chung một state, nên đổi lọc và về trang 1 luôn là một lần ghi.
  const [appliedQuery, setAppliedQuery] = useState<Partial<ListEquipmentQuery>>(() =>
    initialEquipmentQuery({}),
  );
  const [textDraft, setTextDraft] = useState<EquipmentTextDraft>(EMPTY_TEXT_DRAFT);
  const [filtersInitialized, setFiltersInitialized] = useState(false);

  // Danh mục không chờ khởi tạo lọc: tùy chọn đang chờ danh mục, chờ vòng nhau thì màn treo.
  const catalogs = useEquipmentCatalogs(sessionReady);
  const statusItems = catalogs.EQUIPMENT_STATUS.data;
  const serviceItems = catalogs.SERVICE_STATUS.data;
  const typeItems = catalogs.EQUIPMENT_TYPE.data;
  const lineItems = catalogs.EQUIPMENT_LINE.data;
  const allowedFilters = useMemo(
    () =>
      buildEq01Filters({
        EQUIPMENT_STATUS: statusItems,
        SERVICE_STATUS: serviceItems,
        EQUIPMENT_TYPE: typeItems,
        EQUIPMENT_LINE: lineItems,
      }),
    [statusItems, serviceItems, typeItems, lineItems],
  );
  const { restored, remember } = useListView<Partial<ListEquipmentQuery>>('EQ-01');
  const prefs = useListPreferences({
    screenCode: 'EQ-01',
    allowedColumns: EQ01_COLUMNS,
    allowedFilters,
    sourcesReady: EQUIPMENT_CATALOG_GROUPS.every((group) => catalogs[group].isReady),
  });

  // Áp đúng một lần. Quay lại màn thì lấy trang và lọc vừa xem, không chờ gì thêm. Một nhóm danh mục
  // lỗi thì prefs.isPending không bao giờ tắt, nên bắt đầu bằng lọc rỗng. Tùy chọn lỗi cũng bắt đầu
  // bằng lọc rỗng, vì prefs.filters khi đó có thể là bản cũ còn trong cache.
  const isCatalogFailed = EQUIPMENT_CATALOG_GROUPS.some((group) => catalogs[group].isFailed);
  if (!filtersInitialized) {
    if (restored !== undefined) {
      setFiltersInitialized(true);
      setAppliedQuery(restored);
      setTextDraft(textDraftOf(restored));
    } else if (isCatalogFailed) {
      setFiltersInitialized(true);
    } else if (!prefs.isPending) {
      setFiltersInitialized(true);
      setAppliedQuery(initialEquipmentQuery(prefs.error === null ? prefs.filters : {}));
    }
  }

  // Chỉ nhớ trong bộ nhớ. URL của trang không chứa mã đang tìm, trang hay bộ lọc.
  useEffect(() => {
    if (filtersInitialized) {
      remember(appliedQuery);
    }
  }, [filtersInitialized, remember, appliedQuery]);

  const listDenied = useDeniedQuery(equipmentKeys.listEquipment(userId, appliedQuery));
  const isDenied = listDenied.deniedError !== null;
  const equipmentQuery = useListEquipment(
    appliedQuery,
    sessionReady && filtersInitialized && !isDenied,
  );
  const { source: list, error: listError } = filtersInitialized
    ? {
        source: toSourceState(equipmentQuery, listDenied),
        error: listDenied.deniedError ?? equipmentQuery.error,
      }
    : FILTERS_PENDING;

  const items = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const page = appliedQuery.page ?? 1;
  const totalPages = Math.max(1, Math.ceil(total / EQUIPMENT_PAGE_SIZE));
  const isPastLastPage = list.isReady && page > totalPages;
  // Đang tải hay tạm dừng thì tổng đang có là bản cũ của trang này, chưa được lùi theo nó.
  if (isPastLastPage && equipmentQuery.fetchStatus === 'idle') {
    setAppliedQuery((prev) => ({ ...prev, page: totalPages }));
  }

  // Khóa đổi thì xóa dấu từ chối, để quay lại đúng lọc từng bị từ chối vẫn có GET mới.
  const applyFilters = (patch: EquipmentExportQuery) => {
    setFiltersInitialized(true);
    listDenied.retry();
    setAppliedQuery((prev) => applyEquipmentFilters(prev, patch));
  };
  const clearFilters = () => {
    setFiltersInitialized(true);
    listDenied.retry();
    setAppliedQuery(initialEquipmentQuery({}));
    setTextDraft(EMPTY_TEXT_DRAFT);
  };
  const changePage = (next: number) => {
    listDenied.retry();
    setAppliedQuery((prev) => ({ ...prev, page: next }));
  };

  const columnOptions = useMemo(
    () => EQ01_COLUMNS.map((col) => ({ value: col, label: t(`equipment:fields.${col}`) })),
    [t],
  );

  const columns = useMemo<ResponsiveRecordColumn<EquipmentListItemDto>[]>(() => {
    const dash = t('equipment:emptyValue');
    const labelOf = (catalog: typeof statusItems, code: string | null) =>
      code === null ? dash : catalogLabel(catalog, code, language);
    const renderers: Record<Eq01Column, ResponsiveRecordColumn<EquipmentListItemDto>['render']> = {
      terminal_no: (item) => item.terminal_no ?? dash,
      equipment_type: (item) => labelOf(typeItems, item.equipment_type),
      equipment_line: (item) => labelOf(lineItems, item.equipment_line),
      model: (item) => item.model ?? dash,
      customer: (item) => item.customer.name,
      branch: (item) => item.branch?.name ?? dash,
      station: (item) => item.station.name,
      equipment_status: (item) => labelOf(statusItems, item.equipment_status),
      service_status: (item) => labelOf(serviceItems, item.service_status),
      sla_level: (item) => item.sla_level?.name ?? t('equipment:list.noSla'),
      contract_no: (item) => item.contract_no ?? dash,
      module_count: (item) => item.module_count,
      warranty_end: (item) => formatDateOnly(item.warranty_end, dash),
      updated_at: (item) => formatUserDateTime(item.updated_at, dash),
    };
    return [
      {
        key: 'serial_no',
        header: t('equipment:fields.serial_no'),
        mobile: 'title',
        render: (item) => item.serial_no,
      },
      ...EQ01_COLUMNS.filter((col) => prefs.columns.includes(col)).map(
        (col): ResponsiveRecordColumn<EquipmentListItemDto> => ({
          key: col,
          header: t(`equipment:fields.${col}`),
          mobile: col === 'updated_at' ? 'hidden' : 'meta',
          render: renderers[col],
        }),
      ),
    ];
  }, [t, language, prefs.columns, statusItems, serviceItems, typeItems, lineItems]);

  const hasFilters = hasEquipmentFilters(appliedQuery);

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <Stack gap={4} style={{ minWidth: 0 }}>
          <Title order={1}>{t('equipment:list.title')}</Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('equipment:list.subtitle')}
          </Text>
        </Stack>
        <Group wrap="wrap" gap="xs">
          <ListPreferences
            state={prefs}
            options={columnOptions}
            filters={pickPreferenceFilters(appliedQuery)}
            onReset={clearFilters}
          />
        </Group>
      </Group>

      <EquipmentLookup catalogs={catalogs} />

      <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
        <Stack gap="md">
          <Title order={2} size="h4">
            {t('equipment:filters.title')}
          </Title>
          <EquipmentFilters
            appliedQuery={appliedQuery}
            textDraft={textDraft}
            onTextDraftChange={setTextDraft}
            onApply={applyFilters}
            onClear={clearFilters}
            catalogs={catalogs}
            sourcesEnabled={sessionReady}
          />
          {list.isReady && !isPastLastPage ? (
            <Text size="sm" c={tokens.colors.muted} data-testid="equipment-total">
              {t('equipment:list.summaryCount', { count: total })}
            </Text>
          ) : null}
        </Stack>
      </Card>

      <ListStates
        isLoading={list.isPending || isPastLastPage}
        error={listError}
        onRetry={list.retry}
        isEmpty={items.length === 0}
        emptyMessage={t(`equipment:list.empty.${hasFilters ? 'noMatches' : 'none'}`)}
        hasFilters={hasFilters}
        onClearFilters={clearFilters}
      >
        <Stack gap="md">
          <ResponsiveRecords
            records={items}
            getKey={(item) => item.id}
            getTestId={(item) => `equipment-row-${item.id}`}
            columns={columns}
            minTableWidth={1680}
          />
          {totalPages > 1 ? (
            <Group justify={isDesktop ? 'flex-end' : 'center'}>
              <Pagination
                total={totalPages}
                value={page}
                siblings={isDesktop ? 1 : 0}
                classNames={{ control: 'vpm-touch-control' }}
                getControlProps={(control) => ({
                  'aria-label': t(`equipment:list.pagination.${control}`),
                })}
                getItemProps={(item) => ({
                  'aria-label': t('equipment:list.pagination.page', { page: item }),
                })}
                onChange={changePage}
              />
            </Group>
          ) : null}
        </Stack>
      </ListStates>
    </Stack>
  );
}
