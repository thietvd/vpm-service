import { Badge } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { tokens } from '../../theme/tokens.gen';
import { modeLabel } from './template-form';

function modeStyle(mode: string): { backgroundColor: string; color: string } {
  const { colors } = tokens;
  switch (mode) {
    case 'CHAY_THU':
      return { backgroundColor: colors['info-soft'], color: colors.info };
    case 'HO_TRO':
      return { backgroundColor: colors['warning-soft'], color: colors.warning };
    case 'TU_DONG':
      return { backgroundColor: colors['success-soft'], color: colors.success };
    default:
      return { backgroundColor: colors.background, color: colors.muted };
  }
}

export function EmailModeBadge({ mode }: { mode: string }) {
  const { t } = useTranslation('mailbox');
  return (
    <Badge
      component="span"
      variant="light"
      data-testid="email-template-mode"
      styles={{ root: { ...modeStyle(mode), textTransform: 'none', minWidth: 'max-content' } }}
    >
      {modeLabel(t, mode)}
    </Badge>
  );
}
