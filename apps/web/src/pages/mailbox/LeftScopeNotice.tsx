import { ActionIcon } from '@mantine/core';
import { IconX } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { useSession } from '../../session/useSession';
import { clearLeftScope, isLeftScopeAnnounced } from './mail-return';

/** Báo thư vừa lưu đã rời phạm vi của người dùng. Đặt ở danh sách, vì trang của thư không còn. */
export function LeftScopeNotice() {
  const { t } = useTranslation(['mailbox', 'common']);
  const { me, getScopeGeneration } = useSession();
  const [isShown, setIsShown] = useState(() =>
    isLeftScopeAnnounced({ userId: me?.id ?? null, scope: getScopeGeneration() }),
  );
  useEffect(clearLeftScope, []);

  if (!isShown) {
    return null;
  }
  return (
    <AdminAlert
      variant="success"
      action={
        <ActionIcon
          type="button"
          variant="subtle"
          color="gray"
          className="vpm-touch-control"
          aria-label={t('common:close')}
          onClick={() => setIsShown(false)}
        >
          <IconX size={16} aria-hidden="true" />
        </ActionIcon>
      }
    >
      {t('mailbox:return.leftScope')}
    </AdminAlert>
  );
}
