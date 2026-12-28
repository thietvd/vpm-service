import { Badge } from '@mantine/core';
import type { EmailState } from '@vpm/shared';
import { useTranslation } from 'react-i18next';
import { codeLabel, getEmailStateStyle } from './mailbox-format';

export function EmailStateBadge({ state }: { state: EmailState }) {
  const { t } = useTranslation('mailbox');
  const { bg, color } = getEmailStateStyle(state);
  return (
    <Badge
      component="span"
      variant="light"
      styles={{
        root: { backgroundColor: bg, color, textTransform: 'none', minWidth: 'max-content' },
      }}
    >
      {codeLabel(t, 'states', state)}
    </Badge>
  );
}
