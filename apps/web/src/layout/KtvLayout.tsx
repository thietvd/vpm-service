import {
  ActionIcon,
  Alert,
  AppShell,
  Box,
  Button,
  Group,
  Stack,
  Text,
  UnstyledButton,
} from '@mantine/core';
import { IconChecklist, IconLogout, IconUserCircle } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useLocation } from 'react-router';
import { DemoSlot } from '../demo-bridge';
import { useSession } from '../session/useSession';
import { tokens } from '../theme/tokens.gen';

const KTV_NAV_ITEMS = [
  { key: 'my-tickets', path: '/viec-cua-toi', labelKey: 'nav:myTickets', icon: IconChecklist },
  { key: 'account', path: '/tai-khoan', labelKey: 'nav:account', icon: IconUserCircle },
] as const;

export function KtvLayout() {
  const { t } = useTranslation(['common', 'auth', 'nav', 'errors']);
  const { me, signOut, logoutErrorCode, clearLogoutError } = useSession();
  const location = useLocation();

  return (
    <AppShell
      header={{ height: tokens.components.header.height }}
      padding="md"
      styles={{
        main: {
          backgroundColor: tokens.colors.background,
          minHeight: '100vh',
          paddingBottom: `calc(${tokens.components['bottom-nav-ktv'].height} + env(safe-area-inset-bottom) + ${tokens.spacing.lg})`,
        },
        header: {
          backgroundColor: tokens.components.header.backgroundColor,
          borderBottom: `1px solid ${tokens.colors.border}`,
        },
      }}
    >
      <AppShell.Header data-testid="app-header">
        <Group h="100%" px="xs" justify="space-between" wrap="nowrap" gap="xs">
          <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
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

          <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
            <DemoSlot name="role-switcher" />
            {me && (
              <Text
                size="sm"
                fw={tokens.typography['label-md'].fontWeight}
                c={tokens.colors.text}
                truncate="end"
                data-testid="header-user-name"
                style={{ minWidth: 0, maxWidth: 190 }}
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

      <AppShell.Main>
        <Box
          w="100%"
          mx="auto"
          style={{
            maxWidth: tokens.spacing['ktv-column'],
            fontSize: tokens.typography['body-lg'].fontSize,
          }}
        >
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

      <Box
        component="nav"
        aria-label={t('common:appName')}
        data-testid="ktv-bottom-nav"
        style={{
          position: 'fixed',
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 100,
          backgroundColor: tokens.components['bottom-nav-ktv'].backgroundColor,
          borderTop: `1px solid ${tokens.colors.border}`,
          paddingBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        <Group
          h={tokens.components['bottom-nav-ktv'].height}
          mx="auto"
          w="100%"
          grow
          gap={0}
          style={{ maxWidth: tokens.spacing['ktv-column'] }}
        >
          {KTV_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive =
              location.pathname === item.path || location.pathname.startsWith(`${item.path}/`);
            const activeColor = isActive ? tokens.colors.primary : tokens.colors.muted;
            return (
              <UnstyledButton
                key={item.key}
                component={Link}
                to={item.path}
                style={{
                  minHeight: tokens.spacing['touch-target'],
                  minWidth: tokens.spacing['touch-target'],
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: activeColor,
                }}
              >
                <Stack gap={2} align="center">
                  <Icon size={22} />
                  <Text
                    size="xs"
                    fw={
                      isActive
                        ? tokens.typography['label-md'].fontWeight
                        : tokens.typography['body-sm'].fontWeight
                    }
                    c={activeColor}
                  >
                    {t(item.labelKey)}
                  </Text>
                </Stack>
              </UnstyledButton>
            );
          })}
        </Group>
      </Box>
    </AppShell>
  );
}
