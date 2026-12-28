import {
  ActionIcon,
  Alert,
  AppShell,
  Box,
  Burger,
  Button,
  Group,
  Stack,
  Text,
} from '@mantine/core';
import { useDisclosure, useMediaQuery } from '@mantine/hooks';
import { IconLogout } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router';
import { DemoSlot } from '../demo-bridge';
import { useSession } from '../session/useSession';
import { tokens } from '../theme/tokens.gen';
import { NavMenu } from './NavMenu';

export function AppLayout() {
  const [opened, { toggle, close }] = useDisclosure(false);
  const isMobile = useMediaQuery('(max-width: 47.99em)', undefined, {
    getInitialValueInEffect: false,
  });
  const { t } = useTranslation(['common', 'auth', 'errors']);
  const { me, signOut, logoutErrorCode, clearLogoutError } = useSession();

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
        <Group
          h="100%"
          px="xs"
          justify="space-between"
          wrap="nowrap"
          gap="xs"
          style={{ overflow: 'hidden' }}
        >
          <Group gap="xs" wrap="nowrap" style={{ minWidth: 0, flexShrink: 0 }}>
            <Burger
              opened={opened}
              onClick={toggle}
              hiddenFrom="sm"
              size="sm"
              className="vpm-touch-control"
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
              visibleFrom="sm"
              style={{ whiteSpace: 'nowrap' }}
            >
              {t('common:appName')}
            </Text>
          </Group>

          <Group gap={6} wrap="nowrap" justify="flex-end" style={{ minWidth: 0, flex: 1 }}>
            <DemoSlot name="role-switcher" />
            {me && (
              <Text
                size="sm"
                fw={tokens.typography['label-md'].fontWeight}
                c={tokens.colors.text}
                truncate={isMobile ? false : 'end'}
                data-testid="header-user-name"
                style={{ minWidth: 0, flex: '0 1 auto', overflowWrap: 'anywhere' }}
              >
                {me.full_name}
              </Text>
            )}
            <ActionIcon
              variant="subtle"
              color="gray"
              size="lg"
              className="vpm-touch-control"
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

      {/* Khung menu đứng yên theo màn hình, nên menu dài hơn màn thì phải tự cuộn. */}
      <AppShell.Navbar style={{ overflowY: 'auto' }}>
        <NavMenu onNavigate={close} />
      </AppShell.Navbar>

      <AppShell.Main>
        <Box maw={1440} mx="auto" w="100%">
          <Stack gap="md">
            {logoutErrorCode && (
              <Alert
                role="alert"
                withCloseButton
                closeButtonLabel={t('common:close')}
                onClose={clearLogoutError}
                classNames={{ closeButton: 'vpm-touch-control' }}
                styles={{
                  root: {
                    backgroundColor: tokens.colors['danger-soft'],
                    color: tokens.colors.danger,
                  },
                  message: {
                    color: tokens.colors.danger,
                  },
                }}
              >
                <Group justify="space-between" align="center" wrap="wrap" gap="sm">
                  <Text size="sm" c={tokens.colors.danger}>
                    {t(`errors:${logoutErrorCode}`, { defaultValue: t('errors:UNKNOWN') })}
                  </Text>
                  <Button
                    size="xs"
                    variant="outline"
                    color="red"
                    className="vpm-touch-control"
                    onClick={() => {
                      void signOut();
                    }}
                  >
                    {t('common:retry')}
                  </Button>
                </Group>
              </Alert>
            )}
            <DemoSlot name="next-step-notice" />
            <Outlet />
          </Stack>
        </Box>
      </AppShell.Main>
    </AppShell>
  );
}
