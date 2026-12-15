import { Badge } from '@mantine/core';
import type { TicketStatus } from '@vpm/shared';
import { useTranslation } from 'react-i18next';
import { tokens } from '../theme/tokens.gen';

const STATUS_TOKEN_MAP = {
  NEW: tokens.components['badge-status-new'],
  ASSIGN: tokens.components['badge-status-assign'],
  RECEIVING: tokens.components['badge-status-receiving'],
  STARTOFF: tokens.components['badge-status-startoff'],
  ARRIVED: tokens.components['badge-status-arrived'],
  SOLVING: tokens.components['badge-status-solving'],
  SOLVED: tokens.components['badge-status-solved'],
  APPROVAL: tokens.components['badge-status-approval'],
  REJECTED: tokens.components['badge-status-rejected'],
  SUCCESS: tokens.components['badge-status-success'],
  DISCARD: tokens.components['badge-status-discard'],
} as const;

export interface StatusBadgeProps {
  status: TicketStatus;
}

export function StatusBadge({ status }: StatusBadgeProps) {
  const { t } = useTranslation('ticket');
  const styleToken = STATUS_TOKEN_MAP[status];

  return (
    <Badge
      variant="filled"
      radius="xl"
      styles={{
        root: {
          backgroundColor: styleToken.backgroundColor,
          color: styleToken.textColor,
          fontSize: styleToken.typography.fontSize,
          fontWeight: styleToken.typography.fontWeight,
          lineHeight: styleToken.typography.lineHeight,
          borderRadius: styleToken.rounded,
          textTransform: 'none',
          overflow: 'visible',
          height: 'auto',
          minHeight: 'var(--badge-height)',
          width: 'fit-content',
          maxWidth: '100%',
          paddingBlock: tokens.spacing.xs,
        },
        label: {
          overflow: 'visible',
          textOverflow: 'clip',
          whiteSpace: 'normal',
          textAlign: 'center',
        },
      }}
    >
      {t(`status.${status}`)}
    </Badge>
  );
}
