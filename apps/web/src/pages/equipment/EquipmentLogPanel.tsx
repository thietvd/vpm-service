import type { AuditLogDto, Page, PageQuery } from '@vpm/shared';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ListStates } from '../../components/admin/ListStates';
import { AuditTable } from '../../components/AuditTable';
import { ListPreferences } from '../../components/ListPreferences';
import { equipmentDetailKeys, useGetEquipmentLog } from '../../queries/equipment-detail';
import { useListPreferences } from '../../queries/preferences';
import { useSession } from '../../session/useSession';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { useSettledQuery } from '../users/useSettledQuery';
import { EQ02_COLUMNS, EQ02_LOG_COLUMNS, EQ02_LOG_PAGE_SIZE } from './equipment-detail-columns';
import { useReloadDetailOnDenied } from './EquipmentHistoryPanels';
import { EquipmentPanelCard } from './EquipmentInfoPanels';

const NO_FILTERS = {} as const;

/** Hiện đúng dữ liệu máy chủ trả, kể cả giá đã che: lọc hay che ở đây sẽ làm sai số trang. */
export function EquipmentLogPanel({ equipmentId }: { equipmentId: number }) {
  const { t } = useTranslation(['equipment-detail', 'audit']);
  const { me } = useSession();
  const prefs = useListPreferences({
    screenCode: 'EQ-02',
    tableKey: 'log',
    allowedColumns: EQ02_COLUMNS,
    allowedFilters: NO_FILTERS,
  });

  const [page, setPage] = useState(1);
  const logQuery = useMemo<PageQuery>(() => ({ page, page_size: EQ02_LOG_PAGE_SIZE }), [page]);
  const logKey = equipmentDetailKeys.getEquipmentLog(me?.id ?? null, equipmentId, logQuery);
  const denied = useDeniedQuery(logKey);
  const query = useGetEquipmentLog(equipmentId, logQuery, denied.deniedError === null);
  const source = toSourceState(query, denied);
  const settledLog = useSettledQuery<Page<AuditLogDto>>(logKey);
  useReloadDetailOnDenied(equipmentId, denied.deniedError);

  const data = source.data ?? { items: [], total: 0 };
  const totalPages = Math.max(1, Math.ceil(data.total / EQ02_LOG_PAGE_SIZE));
  const isPastLastPage = source.isReady && page > totalPages;
  // Tổng cũ thì chưa được lùi theo: `settledLog` loại bản đã bị đánh dấu cũ. Lần dựng đầu của một
  // trang còn trong cache thì GET chưa bắt đầu, chỉ `fetchStatus` của hook biết là sắp tải.
  if (isPastLastPage && query.fetchStatus === 'idle' && settledLog !== undefined) {
    setPage(totalPages);
  }

  const columnOptions = useMemo(
    () =>
      EQ02_LOG_COLUMNS.map((column) => ({ value: column, label: t(`audit:columns.${column}`) })),
    [t],
  );

  return (
    <EquipmentPanelCard
      testId="equipment-log"
      title={t('equipment-detail:log.title')}
      actions={
        <ListPreferences
          state={prefs}
          options={columnOptions}
          filters={NO_FILTERS}
          onReset={() => undefined}
        />
      }
    >
      <ListStates
        isLoading={source.isPending || isPastLastPage}
        error={denied.deniedError ?? query.error}
        onRetry={source.retry}
        isEmpty={data.items.length === 0}
        emptyMessage={t('equipment-detail:log.empty')}
      >
        <AuditTable
          data={data}
          page={page}
          pageSize={EQ02_LOG_PAGE_SIZE}
          onPageChange={setPage}
          columns={prefs.columns}
        />
      </ListStates>
    </EquipmentPanelCard>
  );
}
