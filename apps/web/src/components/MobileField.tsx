import { Stack, Text } from '@mantine/core';
import { tokens } from '../theme/tokens.gen';

export interface MobileFieldProps {
  label: string;
  value: string;
  tabular?: boolean;
  mono?: boolean;
  muted?: boolean;
}

export function MobileField({
  label,
  value,
  tabular = false,
  mono = false,
  muted = false,
}: MobileFieldProps) {
  return (
    <Stack gap={0} style={{ minWidth: 0 }}>
      <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
        {label}
      </Text>
      <Text
        size="sm"
        c={muted ? tokens.colors.muted : tokens.colors.text}
        style={{
          fontFamily: mono ? tokens.typography['code-sm'].fontFamily : undefined,
          fontFeatureSettings: tabular ? tokens.typography['data-md'].fontFeature : undefined,
          overflowWrap: 'anywhere',
        }}
      >
        {value}
      </Text>
    </Stack>
  );
}
