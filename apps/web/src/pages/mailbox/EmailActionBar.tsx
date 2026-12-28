import { Button, Group } from '@mantine/core';
import { IconBan, IconPencil, IconRefresh } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/** Theo thứ tự hiện trên trang. */
const EMAIL_ACTIONS = ['EDIT', 'REPROCESS', 'IGNORE'] as const;
export type EmailAction = (typeof EMAIL_ACTIONS)[number];

const ICONS: Record<EmailAction, ReactNode> = {
  EDIT: <IconPencil size={16} aria-hidden="true" />,
  REPROCESS: <IconRefresh size={16} aria-hidden="true" />,
  IGNORE: <IconBan size={16} aria-hidden="true" />,
};

export interface EmailActionBarProps {
  /** Đúng danh sách máy chủ trả. Không suy từ trạng thái của thư. */
  allowed: readonly string[];
  isLocked: boolean;
  running: EmailAction | null;
  onAction: (action: EmailAction) => void;
}

export function EmailActionBar({ allowed, isLocked, running, onAction }: EmailActionBarProps) {
  const { t } = useTranslation('mailbox');
  const actions = EMAIL_ACTIONS.filter((action) => allowed.includes(action));
  if (actions.length === 0) {
    return null;
  }
  return (
    <Group gap="sm" wrap="wrap" data-testid="email-actions">
      {actions.map((action) => (
        <Button
          key={action}
          type="button"
          variant="default"
          className="vpm-touch-control"
          leftSection={ICONS[action]}
          disabled={isLocked}
          loading={running === action}
          onClick={() => onAction(action)}
        >
          {t(`mailbox:actions.names.${action}`)}
        </Button>
      ))}
    </Group>
  );
}
