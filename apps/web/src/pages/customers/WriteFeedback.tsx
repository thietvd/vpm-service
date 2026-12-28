import { ActionIcon, Button, Group } from '@mantine/core';
import { IconX } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import type { LatestRecord } from '../users/useLatestRecord';

const WRAPPABLE_STYLE = {
  display: 'inline-block',
  maxWidth: '100%',
  overflowWrap: 'anywhere' as const,
  wordBreak: 'break-word' as const,
};

export interface SavedNoticeProps {
  /** Tên bản ghi vừa lưu. `null` khi không còn được nêu tên, vd nguồn đã bị từ chối. */
  name: string | null;
  needsReload: boolean;
  onReload: () => void;
  onDismiss: () => void;
  /** Thao tác với bản ghi vừa lưu, có cả khi chưa tải lại được. */
  action?: ReactNode;
}

/** Phân biệt "đã lưu" với "đã lưu nhưng chưa tải lại được". Tải lại chỉ gọi GET. */
export function SavedNotice({ name, needsReload, onReload, onDismiss, action }: SavedNoticeProps) {
  const { t } = useTranslation(['customers', 'common']);

  if (needsReload) {
    return (
      <AdminAlert
        variant="warning"
        action={
          <Group gap="xs" wrap="wrap">
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={onReload}
            >
              {t('customers:sync.reload')}
            </Button>
            {action}
          </Group>
        }
      >
        <span style={WRAPPABLE_STYLE}>
          {name !== null
            ? t('customers:sync.savedReloadFailed', { name })
            : t('customers:sync.savedReloadFailedGeneric')}
        </span>
      </AdminAlert>
    );
  }
  if (name === null) {
    return null;
  }
  return (
    <AdminAlert
      variant="success"
      action={
        <Group gap="xs" wrap="nowrap">
          {action}
          <ActionIcon
            type="button"
            variant="subtle"
            color="gray"
            className="vpm-touch-control"
            aria-label={t('common:close')}
            onClick={onDismiss}
          >
            <IconX size={16} aria-hidden="true" />
          </ActionIcon>
        </Group>
      }
    >
      <span style={WRAPPABLE_STYLE}>{t('customers:sync.saved', { name })}</span>
    </AdminAlert>
  );
}

export interface ConflictAlertProps<T> {
  latest: LatestRecord<T> & { reload: () => void };
  onLoad: (record: T) => void;
  /** Thay câu chung khi tải bản mới không bỏ phần đang sửa. */
  message?: string;
}

/** Máy chủ báo lệch phiên bản. Không tự ghép, chờ người dùng tải bản mới. */
export function ConflictAlert<T>({ latest, onLoad, message }: ConflictAlertProps<T>) {
  const { t } = useTranslation('customers');

  if (latest.status === 'missing') {
    return <AdminAlert variant="warning">{t('sync.missing')}</AdminAlert>;
  }
  const isFailed = latest.status === 'failed';
  return (
    <AdminAlert
      variant="warning"
      action={
        <Button
          type="button"
          variant="default"
          className="vpm-touch-control"
          disabled={latest.status === 'loading'}
          onClick={() => {
            if (latest.status === 'ready') {
              onLoad(latest.record);
            } else {
              latest.reload();
            }
          }}
        >
          {isFailed ? t('sync.reload') : t('sync.loadLatest')}
        </Button>
      }
    >
      {message ?? t('sync.conflict')}
      {isFailed ? ` ${t('sync.latestFailed')}` : null}
    </AdminAlert>
  );
}
