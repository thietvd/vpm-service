import { Text } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import type { PageQuery } from '@vpm/shared';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ListStates } from '../../components/admin/ListStates';
import { equipmentDetailKeys, useGetEquipmentTickets } from '../../queries/equipment-detail';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { EquipmentPanelCard } from './EquipmentInfoPanels';

/**
 * Một khối bị từ chối có thể vì cả máy đã ra ngoài phạm vi. Đọc lại chi tiết để trang biết: chi tiết
 * cũng bị từ chối thì trang dọn cả nhóm.
 */
export function useReloadDetailOnDenied(equipmentId: number, deniedError: unknown): void {
  const queryClient = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  useEffect(() => {
    if (deniedError !== null) {
      void queryClient.invalidateQueries({
        queryKey: equipmentDetailKeys.getEquipment(userId, equipmentId),
        exact: true,
      });
    }
  }, [deniedError, queryClient, userId, equipmentId]);
}

/** Module ticket chưa có, nên máy chủ luôn trả trang rỗng. */
const TICKETS_QUERY: PageQuery = { page: 1, page_size: 20 };

export function EquipmentTicketsPanel({ equipmentId }: { equipmentId: number }) {
  const { t } = useTranslation('equipment-detail');
  const { me } = useSession();
  const denied = useDeniedQuery(
    equipmentDetailKeys.getEquipmentTickets(me?.id ?? null, equipmentId, TICKETS_QUERY),
  );
  const query = useGetEquipmentTickets(equipmentId, TICKETS_QUERY, denied.deniedError === null);
  const source = toSourceState(query, denied);
  useReloadDetailOnDenied(equipmentId, denied.deniedError);

  return (
    <EquipmentPanelCard testId="equipment-tickets" title={t('equipment-detail:tickets.title')}>
      <ListStates
        isLoading={source.isPending}
        error={denied.deniedError ?? query.error}
        onRetry={source.retry}
        isEmpty
        emptyMessage={t('equipment-detail:tickets.empty')}
      >
        {null}
      </ListStates>
    </EquipmentPanelCard>
  );
}

/** Chưa có API thay linh kiện, nên khối này không đọc gì. */
export function EquipmentPartsPanel() {
  const { t } = useTranslation('equipment-detail');
  return (
    <EquipmentPanelCard testId="equipment-parts" title={t('equipment-detail:parts.title')}>
      <Text c={tokens.colors.muted}>{t('equipment-detail:parts.empty')}</Text>
    </EquipmentPanelCard>
  );
}
