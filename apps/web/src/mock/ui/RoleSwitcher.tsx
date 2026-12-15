import { ActionIcon, Badge, Button, Group, Menu, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { IconSwitchHorizontal } from '@tabler/icons-react';
import { ApiRequestError } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { MOCK_ACCOUNTS } from '../db/accounts';
import { useDemoSession } from './useDemoSession';

export default function RoleSwitcher() {
  const { t } = useTranslation(['demo', 'errors']);
  const { me } = useSession();
  const { switchRole, isSwitching } = useDemoSession();
  const isCompact = useMediaQuery('(max-width: 47.99em)', undefined, {
    getInitialValueInEffect: false,
  });

  if (!me) {
    return null;
  }

  const handleSwitch = async (username: string) => {
    try {
      await switchRole(username);
    } catch (err: unknown) {
      const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
      notifications.show({
        color: 'red',
        message: t(`errors:${code}`, { defaultValue: t('errors:UNKNOWN') }),
      });
    }
  };

  return (
    <Menu shadow="md" width={260} position="bottom-end" transitionProps={{ duration: 0 }}>
      <Menu.Target>
        {isCompact ? (
          <ActionIcon
            variant="light"
            size="lg"
            loading={isSwitching}
            data-testid="role-switcher-trigger"
            aria-label={t('roleSwitcher.button')}
            title={t('roleSwitcher.button')}
            className="vpm-touch-control"
          >
            <IconSwitchHorizontal size={18} aria-hidden="true" />
          </ActionIcon>
        ) : (
          <Button
            variant="light"
            size="xs"
            px="xs"
            loading={isSwitching}
            leftSection={<IconSwitchHorizontal size={16} aria-hidden="true" />}
            data-testid="role-switcher-trigger"
            aria-label={t('roleSwitcher.button')}
            className="vpm-touch-control"
            styles={{
              root: {
                minHeight: tokens.components['button-secondary'].height,
              },
            }}
          >
            {t('roleSwitcher.button')}
          </Button>
        )}
      </Menu.Target>

      <Menu.Dropdown>
        <Menu.Label>{t('roleSwitcher.menuLabel')}</Menu.Label>
        {MOCK_ACCOUNTS.map((acc) => {
          const isCurrent = me.username === acc.user.username;
          return (
            <Menu.Item
              key={acc.user.username}
              data-demo-switch={acc.user.username}
              className="vpm-touch-nav"
              disabled={isSwitching}
              onClick={() => {
                void handleSwitch(acc.user.username);
              }}
              style={{
                backgroundColor: isCurrent ? tokens.colors['primary-soft'] : undefined,
              }}
            >
              <Stack gap={0}>
                <Group justify="space-between" gap="xs" wrap="nowrap">
                  <Text size="sm" fw={tokens.typography['label-md'].fontWeight}>
                    {acc.user.full_name}
                  </Text>
                  {isCurrent && (
                    <Badge size="xs" variant="light" radius="xl">
                      {t('roleSwitcher.current')}
                    </Badge>
                  )}
                </Group>
                <Text size="xs" c={tokens.colors.muted}>
                  {t(`loginAccounts.scopes.${acc.user.username}`)}
                </Text>
              </Stack>
            </Menu.Item>
          );
        })}
      </Menu.Dropdown>
    </Menu>
  );
}
