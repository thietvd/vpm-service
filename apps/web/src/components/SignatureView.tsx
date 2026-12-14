import { Box, Stack, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { tokens } from '../theme/tokens.gen';

export interface SignatureViewProps {
  path_d: string;
}

export function SignatureView({ path_d }: SignatureViewProps) {
  const { t } = useTranslation(['ticket', 'demo']);
  const padToken = tokens.components['signature-pad'];
  const demoHint = t('demo:signatureHint', { defaultValue: '' });

  return (
    <Stack gap={4}>
      <Box
        style={{
          backgroundColor: padToken.backgroundColor,
          borderColor: tokens.colors.border,
          borderWidth: tokens.components.divider.height,
          borderStyle: 'solid',
          borderRadius: padToken.rounded,
          overflow: 'hidden',
        }}
      >
        <svg
          viewBox="0 0 600 240"
          width="100%"
          role="img"
          aria-label={t('ticket:signature.ariaLabel')}
          style={{ display: 'block', maxHeight: padToken.height }}
        >
          <path
            d={path_d}
            fill="none"
            stroke={padToken.textColor}
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </Box>
      {demoHint ? (
        <Text
          data-testid="signature-view-demo-hint"
          style={{
            fontSize: tokens.typography['body-sm'].fontSize,
            color: tokens.colors.muted,
          }}
        >
          {demoHint}
        </Text>
      ) : null}
    </Stack>
  );
}
