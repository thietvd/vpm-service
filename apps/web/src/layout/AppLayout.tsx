import { ActionIcon, AppShell, Box, Burger, Group, Text } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { IconLogout } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router';
import { DemoSlot } from '../demo-bridge';
import { useSession } from '../session/useSession';
import { tokens } from '../theme/tokens.gen';
import { NavMenu } from './NavMenu';

export function AppLayout() {
  const [opened, { toggle, close }] = useDisclosure(false);
  const { t } = useTranslation(['common', 'auth']);
  const { me, signOut } = useSession();

  return (
    <AppShell
      header={{ height: tokens.components.header.height }}
      navbar={{
        width: 240,
        breakpoint: 'sm',
        collapsed: { mobile: !opened },
      }}
      padding="lg"
      styles={{
        main: {
          backgroundColor: tokens.colors.background,
          minHeight: '100vh',
        },
        header: {
          backgroundColor: tokens.components.header.backgroundColor,
          borderBottom: `1px solid ${tokens.colors.border}`,
        },
        navbar: {
          backgroundColor: tokens.colors.surface,
          borderRight: `1px solid ${tokens.colors.border}`,
        },
      }}
    >
      <AppShell.Header data-testid="app-header">
        <Group h="100%" px="sm" justify="space-between" wrap="nowrap" gap="xs">
          <Group gap="xs" wrap="nowrap" style={{ minWidth: 0, flexShrink: 0 }}>
            <Burger
              opened={opened}
              onClick={toggle}
              hiddenFrom="sm"
              size="sm"
              aria-label={t('common:toggleMenu')}
            />
            <img
              src="/logo-vpm.png"
              alt={t('common:appName')}
              style={{ height: tokens.components.logo.height, width: 'auto', display: 'block' }}
            />
            <Text
              fw={tokens.typography['title-md'].fontWeight}
              size="sm"
              c={tokens.colors.text}
              style={{ whiteSpace: 'nowrap' }}
            >
              {t('common:appName')}
            </Text>
          </Group>

          <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
            <DemoSlot name="role-switcher" />
            {me && (
              <Text
                size="sm"
                fw={tokens.typography['label-md'].fontWeight}
                c={tokens.colors.text}
                truncate="end"
                data-testid="header-user-name"
                style={{ maxWidth: 160 }}
              >
                {me.full_name}
              </Text>
            )}
            <ActionIcon
              variant="subtle"
              color="gray"
              size="lg"
              aria-label={t('auth:logout')}
              onClick={() => {
                void signOut();
              }}
            >
              <IconLogout size={18} />
            </ActionIcon>
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar>
        <NavMenu onNavigate={close} />
      </AppShell.Navbar>

      <AppShell.Main>
        <Box maw={1440} mx="auto" w="100%">
          <DemoSlot name="next-step-notice" />
          <Outlet />
        </Box>
      </AppShell.Main>
    </AppShell>
  );
}
