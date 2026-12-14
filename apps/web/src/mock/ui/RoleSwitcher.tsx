import { Badge, Button, Group, Menu, Stack, Text } from '@mantine/core';
import { IconSwitchHorizontal } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { MOCK_ACCOUNTS } from '../db/accounts';
import { useDemoSession } from './useDemoSession';

export default function RoleSwitcher() {
  const { t } = useTranslation('demo');
  const { me } = useSession();
  const { switchRole, isSwitching } = useDemoSession();

  if (!me) {
    return null;
  }

  return (
    <Menu shadow="md" width={280} position="bottom-end">
      <Menu.Target>
        <Button
          variant="light"
          size="xs"
          loading={isSwitching}
          leftSection={<IconSwitchHorizontal size={16} />}
          data-testid="role-switcher-trigger"
          aria-label={t('roleSwitcher.button')}
          styles={{
            root: {
              minHeight: tokens.components['button-secondary'].height,
            },
          }}
        >
          {t('roleSwitcher.button')}
        </Button>
      </Menu.Target>

      <Menu.Dropdown>
        <Menu.Label>{t('roleSwitcher.menuLabel')}</Menu.Label>
        {MOCK_ACCOUNTS.map((acc) => {
          const isCurrent = me.username === acc.user.username;
          return (
            <Menu.Item
              key={acc.user.username}
              data-demo-switch={acc.user.username}
              disabled={isSwitching}
              onClick={() => {
                void switchRole(acc.user.username);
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
