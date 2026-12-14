import { Card, Stack, Text, Title } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { tokens } from '../theme/tokens.gen';

export function PlaceholderPage({ titleKey }: { titleKey: string }) {
  const { t } = useTranslation(['common', 'nav']);

  return (
    <Stack gap="lg">
      <Title order={1}>{t(titleKey)}</Title>
      <Card bg={tokens.colors.surface} style={{ borderColor: tokens.colors.border }}>
        <Text c={tokens.colors.muted}>{t('common:placeholder.description')}</Text>
      </Card>
    </Stack>
  );
}
