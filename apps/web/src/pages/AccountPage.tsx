import { Badge, Button, Card, Divider, Group, Stack, Text, Title } from '@mantine/core';
import { IconLogout } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../session/useSession';
import { tokens } from '../theme/tokens.gen';

export function AccountPage() {
  const { t } = useTranslation(['common', 'auth']);
  const { me, signOut } = useSession();
  const [signingOut, setSigningOut] = useState(false);

  if (!me) {
    return null;
  }

  const stationSummary = me.stations.all
    ? t('common:account.allStations')
    : me.stations.ids.length > 0
      ? t('common:account.stationCount', { count: me.stations.ids.length })
      : t('common:account.noStations');

  return (
    <Stack gap="lg">
      <Title order={1}>{t('common:account.title')}</Title>

      <Card bg={tokens.colors.surface} style={{ borderColor: tokens.colors.border }}>
        <Stack gap="md">
          <Group justify="space-between" wrap="wrap" gap="xs">
            <Text size="sm" c={tokens.colors.muted}>
              {t('common:account.fullName')}
            </Text>
            <Text fw={tokens.typography['label-md'].fontWeight}>{me.full_name}</Text>
          </Group>

          <Divider color={tokens.colors.border} />

          <Group justify="space-between" wrap="wrap" gap="xs">
            <Text size="sm" c={tokens.colors.muted}>
              {t('common:account.username')}
            </Text>
            <Text ff="monospace">{me.username}</Text>
          </Group>

          {me.email && (
            <>
              <Divider color={tokens.colors.border} />
              <Group justify="space-between" wrap="wrap" gap="xs">
                <Text size="sm" c={tokens.colors.muted}>
                  {t('common:account.email')}
                </Text>
                <Text>{me.email}</Text>
              </Group>
            </>
          )}

          {me.phone && (
            <>
              <Divider color={tokens.colors.border} />
              <Group justify="space-between" wrap="wrap" gap="xs">
                <Text size="sm" c={tokens.colors.muted}>
                  {t('common:account.phone')}
                </Text>
                <Text>{me.phone}</Text>
              </Group>
            </>
          )}

          <Divider color={tokens.colors.border} />

          <Group justify="space-between" wrap="wrap" gap="xs">
            <Text size="sm" c={tokens.colors.muted}>
              {t('common:account.roles')}
            </Text>
            <Group gap="xs" wrap="wrap">
              {me.roles.map((role) => (
                <Badge key={role} variant="light" radius="xl">
                  {t(`common:account.roleLabels.${role}`, { defaultValue: role })}
                </Badge>
              ))}
            </Group>
          </Group>

          <Divider color={tokens.colors.border} />

          <Group justify="space-between" wrap="wrap" gap="xs">
            <Text size="sm" c={tokens.colors.muted}>
              {t('common:account.stations')}
            </Text>
            <Text>{stationSummary}</Text>
          </Group>

          <Divider color={tokens.colors.border} />

          <Group justify="flex-end">
            <Button
              variant="outline"
              color="red"
              loading={signingOut}
              leftSection={<IconLogout size={16} />}
              styles={{
                root: {
                  minHeight: tokens.spacing['touch-target'],
                },
              }}
              onClick={() => {
                setSigningOut(true);
                void signOut().finally(() => setSigningOut(false));
              }}
            >
              {t('common:account.signOut')}
            </Button>
          </Group>
        </Stack>
      </Card>
    </Stack>
  );
}
