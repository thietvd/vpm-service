import { Badge, Button, Group, Stack, Title } from '@mantine/core';
import { IconEdit } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import type { EquipmentDetailDto } from '@vpm/shared';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import {
  equipmentDetailKeys,
  useEquipmentContactsUpdate,
  useEquipmentUpdate,
  useGetEquipment,
} from '../../queries/equipment-detail';
import { useSession } from '../../session/useSession';
import { useSessionReady } from '../../session/useSessionReady';
import { useRecordModal } from '../customers/useRecordModal';
import { SavedNotice } from '../customers/WriteFeedback';
import { NotFoundPage } from '../NotFoundPage';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { useLatestRecord } from '../users/useLatestRecord';
import { BiosPasswordDialog } from './BiosPasswordDialog';
import { catalogLabel } from './equipment-filters';
import { hasSensitiveAccess, isContactsConflict } from './equipment-form';
import {
  EquipmentContactsModal,
  type EquipmentContactsSubmitPayload,
} from './EquipmentContactsModal';
import { EquipmentContactsPanel } from './EquipmentContactsPanel';
import { EquipmentFormModal, type EquipmentFormSubmitPayload } from './EquipmentFormModal';
import { EquipmentPartsPanel, EquipmentTicketsPanel } from './EquipmentHistoryPanels';
import { EquipmentBasicPanel, EquipmentInstallPanel } from './EquipmentInfoPanels';
import { EquipmentLogPanel } from './EquipmentLogPanel';
import { EquipmentModulesPanel } from './EquipmentModulesPanel';
import { useEquipmentCatalogs } from './useEquipmentCatalogs';
import { useOsCatalog } from './useOsCatalog';

const ID_RE = /^[1-9]\d*$/;
const MAX_ID = 2_147_483_647;

/** Cùng luật với `isValidRouteId`. Không nhập hàm đó, vì `route-access` nhập ngược lại trang này. */
export function parseEquipmentId(raw: string | undefined): number | null {
  if (raw === undefined || !ID_RE.test(raw)) {
    return null;
  }
  const id = Number(raw);
  return id <= MAX_ID ? id : null;
}

/** Đổi máy thì dựng lại cả cây, để hộp, nháp và trang nhật ký của máy trước không còn. */
export function EquipmentDetailPage() {
  const { id } = useParams();
  const equipmentId = parseEquipmentId(id);
  return equipmentId === null ? (
    <NotFoundPage />
  ) : (
    <EquipmentDetail key={equipmentId} equipmentId={equipmentId} />
  );
}

function EquipmentDetail({ equipmentId }: { equipmentId: number }) {
  const { t, i18n } = useTranslation(['equipment-detail', 'common', 'errors']);
  const queryClient = useQueryClient();
  const { can } = useSession();
  const { ready, userId } = useSessionReady({ permission: 'equipment.view' });
  const catalogs = useEquipmentCatalogs(ready);
  const os = useOsCatalog(ready);

  const detailKey = equipmentDetailKeys.getEquipment(userId, equipmentId);
  const denied = useDeniedQuery(detailKey);
  const isDenied = denied.deniedError !== null;
  const detailQuery = useGetEquipment(equipmentId, !isDenied);
  const source = toSourceState(detailQuery, denied);
  const equipment = source.data;
  // Nhật ký giữ giá cũ và mới, nên phải xóa cả nhóm chứ không chỉ chi tiết. Làm sau khi dựng: lúc
  // này các khối đã gỡ, nên không khối nào tạo lại truy vấn vừa xóa.
  useEffect(() => {
    if (isDenied) {
      queryClient.removeQueries({ queryKey: ['equipment'] });
    }
  }, [isDenied, queryClient]);

  const updateEquipment = useEquipmentUpdate(equipmentId);
  const updateContacts = useEquipmentContactsUpdate(equipmentId);
  const equipmentRecord = useRecordModal<EquipmentDetailDto>({
    queryKey: detailKey,
    query: detailQuery,
    isDenied,
    write: updateEquipment,
  });
  const contactsRecord = useRecordModal<EquipmentDetailDto>({
    queryKey: detailKey,
    query: detailQuery,
    isDenied,
    write: updateContacts,
    isConflict: isContactsConflict,
  });
  const latestOptions = {
    queryKey: detailKey,
    query: detailQuery,
    pick: (data: EquipmentDetailDto) => data,
  };
  const latestEquipment = useLatestRecord<EquipmentDetailDto, EquipmentDetailDto>(latestOptions);
  const latestContacts = useLatestRecord<EquipmentDetailDto, EquipmentDetailDto>(latestOptions);

  const showBios =
    equipment !== undefined && hasSensitiveAccess(can('equipment.view_sensitive'), equipment);
  const [biosOpen, setBiosOpen] = useState(false);
  // Đặt lại hẳn chứ không chỉ ẩn, để có quyền trở lại thì hộp không tự mở.
  if (biosOpen && !showBios) {
    setBiosOpen(false);
  }

  // Mất quyền xem giá mà trang vẫn mở: nhật ký đang hiện và các bản đang nằm trong cache còn giá
  // đọc từ lúc có quyền. Xóa hết, riêng nhật ký thì đọc lại để lấy bản máy chủ đã che.
  const hadSensitiveRef = useRef(false);
  const hasDetail = equipment !== undefined;
  useEffect(() => {
    if (showBios) {
      hadSensitiveRef.current = true;
    } else if (isDenied) {
      // Đã xóa cả nhóm ở trên.
      hadSensitiveRef.current = false;
    } else if (hasDetail && hadSensitiveRef.current) {
      hadSensitiveRef.current = false;
      queryClient.removeQueries({ queryKey: ['equipment'], type: 'inactive' });
      void queryClient.resetQueries({
        queryKey: ['equipment', 'getEquipmentLog', userId, equipmentId],
      });
    }
  }, [showBios, isDenied, hasDetail, queryClient, userId, equipmentId]);

  const submitEquipment = (payload: EquipmentFormSubmitPayload) => {
    if (payload.kind !== 'edit') {
      return;
    }
    const { openSeq, id, input } = payload;
    void equipmentRecord.submit({ openSeq, targetId: id }, (expectedScope) =>
      updateEquipment.update({ input, expectedScope }),
    );
  };
  const submitContacts = ({ openSeq, base, input }: EquipmentContactsSubmitPayload) => {
    void contactsRecord.submit({ openSeq, targetId: base.id }, (expectedScope) =>
      updateContacts.update({ base, input, expectedScope }),
    );
  };

  // Hai hộp chung khóa ghi, nên `needsReload` của hai bên luôn bằng nhau. Khóa có thể đang chờ từ
  // lần lưu trước khi vào trang, nên chưa có dữ liệu cũng phải báo.
  const notice = (
    <SavedNotice
      name={(contactsRecord.saved ?? equipmentRecord.saved)?.serial_no ?? null}
      needsReload={equipmentRecord.needsReload}
      onReload={source.retry}
      onDismiss={() => {
        equipmentRecord.dismissSaved();
        contactsRecord.dismissSaved();
      }}
    />
  );

  if (equipment === undefined) {
    return (
      <Stack gap="lg">
        {notice}
        {source.isFailed ? (
          <ErrorState error={denied.deniedError ?? detailQuery.error} onRetry={source.retry} />
        ) : (
          <LoadingState rows={6} />
        )}
      </Stack>
    );
  }

  const { equipment_status: status } = equipment;
  const equipmentModal = equipmentRecord.modal;
  const contactsModal = contactsRecord.modal;

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <Group gap="sm" wrap="wrap" style={{ minWidth: 0 }}>
          <Title order={1} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {equipment.serial_no}
          </Title>
          <Badge
            variant="light"
            color="gray"
            tt="none"
            data-testid="equipment-status"
            style={{ maxWidth: '100%', flexShrink: 0 }}
          >
            {status === null
              ? t('equipment-detail:noStatus')
              : catalogLabel(catalogs.EQUIPMENT_STATUS.data, status, i18n.language)}
          </Badge>
        </Group>
        {can('equipment.manage') ? (
          <Button
            type="button"
            className="vpm-touch-control"
            disabled={equipmentRecord.isLocked}
            leftSection={<IconEdit size={16} aria-hidden="true" />}
            onClick={() => {
              contactsRecord.dismissSaved();
              equipmentRecord.open({ kind: 'edit', base: equipment });
            }}
          >
            {t('equipment-detail:edit')}
          </Button>
        ) : null}
      </Group>

      {notice}
      {source.isFailed && !equipmentRecord.needsReload ? (
        <AdminAlert
          variant="danger"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={source.retry}
            >
              {t('common:retry')}
            </Button>
          }
        >
          {translateApiError(t, detailQuery.error)}
        </AdminAlert>
      ) : null}

      <EquipmentBasicPanel
        equipment={equipment}
        catalogs={catalogs}
        os={os}
        showBios={showBios}
        onReadBios={() => setBiosOpen(true)}
      />
      <EquipmentInstallPanel equipment={equipment} />
      <EquipmentContactsPanel
        equipment={equipment}
        isLocked={contactsRecord.isLocked}
        onManage={() => {
          equipmentRecord.dismissSaved();
          contactsRecord.open({ kind: 'edit', base: equipment });
        }}
      />
      <EquipmentModulesPanel equipmentId={equipmentId} />
      <EquipmentPartsPanel />
      <EquipmentTicketsPanel equipmentId={equipmentId} />
      <EquipmentLogPanel equipmentId={equipmentId} />

      {/* Các hộp nằm ngoài khối, để khối tải lại hay lỗi không gỡ hộp đang nhập. */}
      {equipmentModal !== null ? (
        <EquipmentFormModal
          key={equipmentModal.openSeq}
          target={equipmentModal}
          catalogs={catalogs}
          os={os}
          conflict={equipmentRecord.hasConflict ? latestEquipment : null}
          isSubmitting={equipmentRecord.isSaving}
          submitError={equipmentRecord.submitError}
          onLatestLoaded={() => equipmentRecord.latestLoaded(equipmentModal.openSeq)}
          onClose={() => equipmentRecord.close(equipmentModal.openSeq)}
          onSubmit={submitEquipment}
        />
      ) : null}
      {contactsModal?.kind === 'edit' ? (
        <EquipmentContactsModal
          key={contactsModal.openSeq}
          target={contactsModal}
          conflict={contactsRecord.hasConflict ? latestContacts : null}
          isSubmitting={contactsRecord.isSaving}
          submitError={contactsRecord.submitError}
          onLatestLoaded={() => contactsRecord.latestLoaded(contactsModal.openSeq)}
          onClose={() => contactsRecord.close(contactsModal.openSeq)}
          onSubmit={submitContacts}
        />
      ) : null}
      {biosOpen ? (
        <BiosPasswordDialog equipmentId={equipmentId} onClose={() => setBiosOpen(false)} />
      ) : null}
    </Stack>
  );
}
