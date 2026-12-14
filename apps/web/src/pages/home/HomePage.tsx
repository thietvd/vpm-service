import '@mantine/charts/styles.css';
import { Badge, Grid, Group, Stack, Text, Title } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { DemoSlot } from '../../demo-bridge';
import { tokens } from '../../theme/tokens.gen';
import { ByStationStatus } from './widgets/ByStationStatus';
import { EmailQueue } from './widgets/EmailQueue';
import { Today } from './widgets/Today';
import { Todo } from './widgets/Todo';
import { TopFaultyEquipment } from './widgets/TopFaultyEquipment';

export function HomePage() {
  const { t } = useTranslation('dashboard');

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="md">
        <Stack gap={0}>
          <Group gap="sm" align="center" wrap="wrap">
            <Title order={1}>{t('title')}</Title>
            <Badge
              variant="light"
              styles={{
                root: {
                  backgroundColor: tokens.colors['info-soft'],
                  color: tokens.colors.info,
                  textTransform: 'none',
                },
              }}
            >
              {t('autoRefreshHint')}
            </Badge>
          </Group>
          <Text size="sm" c={tokens.colors.muted}>
            {t('subtitle')}
          </Text>
        </Stack>

        <DemoSlot name="home-reset" />
      </Group>

      <Grid gap="lg">
        <Grid.Col span={{ base: 12, lg: 8 }}>
          <Todo />
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 4 }}>
          <EmailQueue />
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 6 }}>
          <Today />
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 6 }}>
          <TopFaultyEquipment />
        </Grid.Col>
        <Grid.Col span={12}>
          <ByStationStatus />
        </Grid.Col>
      </Grid>
    </Stack>
  );
}
