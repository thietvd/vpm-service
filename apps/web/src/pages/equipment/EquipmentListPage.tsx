import { Box, Button, Card, Group, Pagination, Stack, Text, Title } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconDownload, IconPlus } from '@tabler/icons-react';
import {
  ApiRequestError,
  exportEquipment,
  toEquipmentExportQuery,
  type EquipmentExportQuery,
} from '@vpm/api-client';
import type {
  EquipmentDetailDto,
  EquipmentListItemDto,
  ListEquipmentQuery,
  Page,
} from '@vpm/shared';
import type { TFunction } from 'i18next';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { http } from '../../api/http';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { ListStates } from '../../components/admin/ListStates';
import {
  ResponsiveRecords,
  type ResponsiveRecordAction,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { ListPreferences } from '../../components/ListPreferences';
import { translateApiError } from '../../i18n/api-error';
import { useBlobDownload } from '../../queries/blob-download';
import { equipmentKeys, useListEquipment } from '../../queries/equipment';
import { useEquipmentCreate } from '../../queries/equipment-detail';
import { useListPreferences, useListView } from '../../queries/preferences';
import { useSession } from '../../session/useSession';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { useRecordModal } from '../customers/useRecordModal';
import { SavedNotice } from '../customers/WriteFeedback';
import { toSourceState, useDeniedQuery, type SourceState } from '../users/useDeniedQuery';
import { useSettledQuery } from '../users/useSettledQuery';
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
import { EquipmentFormModal, type EquipmentFormSubmitPayload } from './EquipmentFormModal';
import { EquipmentLookup } from './EquipmentLookup';
import { SerialText } from './SerialText';
import { useEquipmentCatalogs } from './useEquipmentCatalogs';
import { useOsCatalog } from './useOsCatalog';

/** Danh sách khi chưa biết phải lọc gì: như đang tải, không hiện bản hay lỗi có sẵn trong cache. */
const FILTERS_PENDING = {
  query: { status: 'pending', fetchStatus: 'fetching', dataUpdatedAt: 0, isSuccess: false },
  source: {
    data: undefined,
    isPending: true,
    isReady: false,
    isFailed: false,
    retry: () => undefined,
  } satisfies SourceState<Page<EquipmentListItemDto>>,
  error: null,
} as const;

const EXPORT_FILE_NAME = 'vpm-equipment-export.xlsx';

/** Hai mã có câu riêng, vì câu chung nói sai nguyên nhân của lệnh xuất. */
function describeExportError(t: TFunction, error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.status === 400 && error.code === 'VALIDATION_FAILED') {
      return t('equipment:export.tooMany');
    }
    if (error.status === 429 && error.details?.['reason'] !== 'LOCK_TIMEOUT') {
      return t('equipment:export.busy');
    }
  }
  return translateApiError(t, error);
}

export function EquipmentListPage() {
  const { t, i18n } = useTranslation(['equipment', 'equipment-detail', 'common']);
  const navigate = useNavigate();
  const { can } = useSession();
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

  const listKey = equipmentKeys.listEquipment(userId, appliedQuery);
  const listDenied = useDeniedQuery(listKey);
  const isDenied = listDenied.deniedError !== null;
  const equipmentQuery = useListEquipment(
    appliedQuery,
    sessionReady && filtersInitialized && !isDenied,
  );
  // Truy vấn chưa bật vẫn trả bản trong cache, nên mở hộp và xác nhận tải lại cũng lấy từ đây.
  const {
    source: list,
    error: listError,
    query: listQuery,
  } = filtersInitialized
    ? {
        source: toSourceState(equipmentQuery, listDenied),
        error: listDenied.deniedError ?? equipmentQuery.error,
        query: equipmentQuery,
      }
    : FILTERS_PENDING;
  const settledList = useSettledQuery<Page<EquipmentListItemDto>>(listKey);

  const createEquipment = useEquipmentCreate();
  const record = useRecordModal<EquipmentDetailDto>({
    queryKey: listKey,
    query: listQuery,
    isDenied,
    write: createEquipment,
  });
  const { modal } = record;
  // Danh sách không cần hệ điều hành, nên chỉ đọc khi mở hộp.
  const os = useOsCatalog(sessionReady && modal !== null);

  const items = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const page = appliedQuery.page ?? 1;
  const totalPages = Math.max(1, Math.ceil(total / EQUIPMENT_PAGE_SIZE));
  const isPastLastPage = list.isReady && page > totalPages;
  // Đang mở hộp mà đổi trang thì nguồn của hộp đổi theo, nên chờ đóng hộp rồi mới lùi. Tổng cũ thì
  // chưa được lùi theo: `settledList` loại bản đã bị đánh dấu cũ. Lần dựng đầu của một trang còn trong
  // cache thì GET chưa bắt đầu nên `settledList` vẫn có bản cũ, chỉ `fetchStatus` của hook biết là sắp tải.
  if (
    isPastLastPage &&
    equipmentQuery.fetchStatus === 'idle' &&
    settledList !== undefined &&
    modal === null
  ) {
    setAppliedQuery((prev) => ({ ...prev, page: totalPages }));
  }

  const { isDownloading, download } = useBlobDownload('equipment.view');
  // Giữ lỗi gốc, dịch lúc dựng để câu đổi theo ngôn ngữ.
  const [exportError, setExportError] = useState<unknown>(null);
  // Tệp theo lọc lúc bấm. Đổi lọc khi đang tải không hủy và không đổi tệp.
  const exportList = async () => {
    setExportError(null);
    const result = await download({
      request: (signal) => exportEquipment(http, toEquipmentExportQuery(appliedQuery), signal),
      fileName: EXPORT_FILE_NAME,
    });
    if (result.status === 'error') {
      setExportError(result.error);
    }
  };

  // Khóa đổi thì xóa dấu từ chối, để quay lại đúng lọc từng bị từ chối vẫn có GET mới.
  const applyFilters = (patch: EquipmentExportQuery) => {
    setFiltersInitialized(true);
    setExportError(null);
    listDenied.retry();
    setAppliedQuery((prev) => applyEquipmentFilters(prev, patch));
  };
  const clearFilters = () => {
    setFiltersInitialized(true);
    setExportError(null);
    listDenied.retry();
    setAppliedQuery(initialEquipmentQuery({}));
    setTextDraft(EMPTY_TEXT_DRAFT);
  };
  const changePage = (next: number) => {
    listDenied.retry();
    setAppliedQuery((prev) => ({ ...prev, page: next }));
  };

  const openDetail = (id: number) => void navigate(`/thiet-bi/${id}`);
  // Theo `saved` chứ không trong callback của lệnh ghi: `saved` mất khi đổi phạm vi.
  const savedId = record.saved?.id ?? null;
  useEffect(() => {
    if (savedId !== null) {
      void navigate(`/thiet-bi/${savedId}`);
    }
  }, [savedId, navigate]);

  const submitCreate = (payload: EquipmentFormSubmitPayload) => {
    if (payload.kind !== 'create') {
      return;
    }
    const { openSeq, input } = payload;
    void record.submit({ openSeq, targetId: null }, (expectedScope) =>
      createEquipment.create({ input, expectedScope }),
    );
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
        render: (item) => <SerialText value={item.serial_no} />,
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

  const rowActions: ResponsiveRecordAction<EquipmentListItemDto>[] = [
    {
      key: 'open',
      label: t('equipment:lookup.open'),
      ariaLabel: (item) => t('equipment:lookup.openItem', { serial: item.serial_no }),
      onClick: (item) => openDetail(item.id),
    },
  ];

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
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            disabled={!filtersInitialized}
            loading={isDownloading}
            leftSection={<IconDownload size={16} aria-hidden="true" />}
            onClick={() => void exportList()}
          >
            {t('equipment:export.button')}
          </Button>
          {/* Khách hàng là bắt buộc khi tạo, nên thiếu quyền xem khách thì không tạo được. */}
          {can('equipment.manage') && can('customer.view') ? (
            <Button
              type="button"
              className="vpm-touch-control"
              disabled={record.isLocked}
              leftSection={<IconPlus size={16} aria-hidden="true" />}
              onClick={() => record.open({ kind: 'create' })}
            >
              {t('equipment-detail:create')}
            </Button>
          ) : null}
        </Group>
      </Group>

      {exportError !== null ? (
        <Box data-testid="equipment-export-error">
          <AdminAlert variant="danger">{describeExportError(t, exportError)}</AdminAlert>
        </Box>
      ) : null}

      {/* Tạo xong thì sang chi tiết ngay, nên ở đây chỉ báo khi chưa đọc lại được danh sách. */}
      <SavedNotice
        name={null}
        needsReload={record.needsReload}
        onReload={list.retry}
        onDismiss={record.dismissSaved}
      />

      <EquipmentLookup catalogs={catalogs} onOpen={openDetail} />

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
            actions={rowActions}
            actionsHeader={t('equipment:lookup.actionsHeader')}
            minTableWidth={1820}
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

      {/* Ngoài ListStates, để danh sách lỗi không gỡ hộp đang nhập. */}
      {modal !== null ? (
        <EquipmentFormModal
          key={modal.openSeq}
          target={modal}
          catalogs={catalogs}
          os={os}
          conflict={null}
          isSubmitting={record.isSaving}
          submitError={record.submitError}
          onLatestLoaded={() => record.latestLoaded(modal.openSeq)}
          onClose={() => record.close(modal.openSeq)}
          onSubmit={submitCreate}
        />
      ) : null}
    </Stack>
  );
}
