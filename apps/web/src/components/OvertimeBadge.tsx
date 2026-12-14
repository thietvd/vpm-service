import { Badge } from '@mantine/core';
import { IconClock } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { tokens } from '../theme/tokens.gen';

export interface OvertimeBadgeProps {
  is_overtime: boolean;
}

export function OvertimeBadge({ is_overtime }: OvertimeBadgeProps) {
  const { t } = useTranslation('ticket');

  if (!is_overtime) {
    return null;
  }

  const badgeToken = tokens.components['badge-overtime'];

  return (
    <Badge
      variant="filled"
      leftSection={<IconClock size={14} stroke={2} aria-hidden="true" />}
      styles={{
        root: {
          backgroundColor: badgeToken.backgroundColor,
          color: badgeToken.textColor,
          fontSize: badgeToken.typography.fontSize,
          fontWeight: badgeToken.typography.fontWeight,
          lineHeight: badgeToken.typography.lineHeight,
          borderRadius: badgeToken.rounded,
          textTransform: 'none',
        },
      }}
    >
      {t('overtime')}
    </Badge>
  );
}
