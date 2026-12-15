import { Button, Card, Stack, Text, Title } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { landingFor } from '../session/landing';
import { useSession } from '../session/useSession';
import { tokens } from '../theme/tokens.gen';

export function NoAccessPage() {
  const { t } = useTranslation('common');
  const { roles } = useSession();

  return (
    <Card bg={tokens.colors.surface} style={{ borderColor: tokens.colors.border }}>
      <Stack gap="md" align="flex-start">
        <Title order={1}>{t('noAccess.title')}</Title>
        <Text c={tokens.colors.muted}>{t('noAccess.description')}</Text>
        <Button component={Link} to={landingFor(roles)}>
          {t('backHome')}
        </Button>
      </Stack>
    </Card>
  );
}
