import {
  ActionIcon,
  Alert,
  AppShell,
  Box,
  Button,
  Center,
  Group,
  Loader,
  Stack,
  Text,
} from '@mantine/core';
import { IconLogout } from '@tabler/icons-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  createBrowserRouter,
  Navigate,
  Outlet,
  useLocation,
  useMatches,
  useNavigate,
  type RouteObject,
} from 'react-router';
import { AppLayout } from './layout/AppLayout';
import { KtvLayout } from './layout/KtvLayout';
import { NoAccessPage } from './pages/NoAccessPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { accountRoutes } from './routes/account';
import { approvalsRoutes } from './routes/approvals';
import { authRoutes } from './routes/auth';
import { coordRoutes } from './routes/coord';
import { ktvRoutes } from './routes/ktv';
import {
  ManagementRoutesContext,
  managementRoutes,
  useActiveManagementRoutes,
  type ManagementRoute,
} from './routes/management';
import { canEnter, isKnownRoute } from './routes/route-access';
import { samplesRoutes } from './routes/samples';
import { landingFor } from './session/landing';
import { SessionProvider } from './session/SessionProvider';
import { useSession } from './session/useSession';
import { tokens } from './theme/tokens.gen';

interface RouteHandle {
  titleKey?: string;
}

function buildDemoRoutes(): RouteObject[] {
  if (import.meta.env.VITE_MOCK_API !== '1') {
    return [];
  }
  return [...coordRoutes, ...ktvRoutes, ...approvalsRoutes, ...samplesRoutes];
}

function toManagementRouteObjects(routes: readonly ManagementRoute[]): RouteObject[] {
  return routes.map((route) => {
    const Page = route.component;
    return {
      path: route.path,
      element: <Page />,
      handle: { titleKey: route.titleKey },
    };
  });
}

function DocumentTitle() {
  const { t } = useTranslation(['common', 'nav']);
  const matches = useMatches();
  const location = useLocation();
  const { me, status } = useSession();
  const activeRoutes = useActiveManagementRoutes();

  const routeTitleKey = [...matches]
    .reverse()
    .map((m) => (m.handle as RouteHandle | undefined)?.titleKey)
    .find((k): k is string => typeof k === 'string');

  let effectiveTitleKey = routeTitleKey;
  if (location.pathname === '/dang-nhap') {
    effectiveTitleKey = 'nav:login';
  } else if (status === 'authenticated' && me) {
    if (me.must_change_password) {
      effectiveTitleKey = 'nav:account';
    } else if (import.meta.env.VITE_MOCK_API !== '1' && location.pathname === '/') {
      effectiveTitleKey = 'nav:account';
    } else if (!isKnownRoute(location.pathname, activeRoutes)) {
      effectiveTitleKey = 'nav:notFound';
    } else if (!canEnter(location.pathname, me, activeRoutes)) {
      effectiveTitleKey = 'common:noAccess.title';
    }
  }

  useEffect(() => {
    const appName = t('common:appName');
    if (effectiveTitleKey) {
      document.title = `${t(effectiveTitleKey)} – ${appName}`;
    } else {
      document.title = appName;
    }
  }, [t, effectiveTitleKey]);

  return null;
}

function RootShell({
  overrideManagementRoutes,
}: {
  overrideManagementRoutes?: readonly ManagementRoute[];
}) {
  return (
    <ManagementRoutesContext.Provider value={overrideManagementRoutes}>
      <SessionProvider>
        <DocumentTitle />
        <Outlet />
      </SessionProvider>
    </ManagementRoutesContext.Provider>
  );
}

function ForcedPasswordShell() {
  const { t } = useTranslation(['common', 'auth', 'errors']);
  const { me, signOut, logoutErrorCode, clearLogoutError } = useSession();

  return (
    <AppShell
      header={{ height: tokens.components.header.height }}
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
            {me && (
              <Text
                size="sm"
                fw={tokens.typography['label-md'].fontWeight}
                c={tokens.colors.text}
                truncate="end"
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

      <AppShell.Main>
        <Box maw={600} mx="auto" w="100%">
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
            <Outlet />
          </Stack>
        </Box>
      </AppShell.Main>
    </AppShell>
  );
}

export function ProtectedShell() {
  const { me, roles, status, endReason, endSeq, scopeSeq, isLoggingOut, isRevalidating } =
    useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const redirectedSeqRef = useRef<number | null>(null);

  useEffect(() => {
    if (status === 'loading' || isLoggingOut || isRevalidating) {
      return;
    }
    if (status !== 'anonymous' && me) {
      return;
    }
    if (redirectedSeqRef.current === endSeq) {
      return;
    }
    redirectedSeqRef.current = endSeq;

    if (endReason === 'logout') {
      void navigate('/dang-nhap', { replace: true });
      return;
    }
    const target =
      import.meta.env.VITE_MOCK_API === '1'
        ? `${location.pathname}${location.search}`
        : location.pathname;
    void navigate(`/dang-nhap?next=${encodeURIComponent(target)}`, { replace: true });
  }, [
    status,
    me,
    isLoggingOut,
    isRevalidating,
    endReason,
    endSeq,
    location.pathname,
    location.search,
    navigate,
  ]);

  if (status === 'loading' || isLoggingOut || isRevalidating || status === 'anonymous' || !me) {
    return (
      <Center mih="100vh" bg={tokens.colors.background}>
        <Loader />
      </Center>
    );
  }

  if (me.must_change_password) {
    if (location.pathname !== '/tai-khoan') {
      return <Navigate to="/tai-khoan" replace />;
    }
    return <ForcedPasswordShell key={scopeSeq} />;
  }

  if (import.meta.env.VITE_MOCK_API === '1') {
    const isKtvRoute =
      location.pathname === '/viec-cua-toi' || location.pathname.startsWith('/viec-cua-toi/');
    const isKtvUser = landingFor(roles) === '/viec-cua-toi';
    const useKtvLayout = isKtvRoute || (location.pathname === '/tai-khoan' && isKtvUser);
    if (useKtvLayout) {
      return <KtvLayout key={scopeSeq} />;
    }
  }

  return <AppLayout key={scopeSeq} />;
}

function ProtectedContentGuard() {
  const { me, roles } = useSession();
  const location = useLocation();
  const activeRoutes = useActiveManagementRoutes();

  if (!me) {
    return null;
  }

  if (me.must_change_password) {
    if (location.pathname !== '/tai-khoan') {
      return <Navigate to="/tai-khoan" replace />;
    }
    return <Outlet />;
  }

  if (import.meta.env.VITE_MOCK_API !== '1' && location.pathname === '/') {
    return <Navigate to="/tai-khoan" replace />;
  }

  if (!isKnownRoute(location.pathname, activeRoutes)) {
    return <NotFoundPage />;
  }

  if (!canEnter(location.pathname, me, activeRoutes)) {
    // `/` là trang chủ điều phối ở bản mẫu; vai trò khác mở `/` về trang đầu của vai trò mình.
    const landing = landingFor(roles);
    if (location.pathname === '/' && landing !== '/') {
      return <Navigate to={landing} replace />;
    }
    return <NoAccessPage />;
  }

  return <Outlet />;
}

export function buildAppRoutes(opts?: {
  managementRoutes?: readonly ManagementRoute[];
}): RouteObject[] {
  const overrideRoutes = opts?.managementRoutes;
  const featureRoutes: RouteObject[] =
    overrideRoutes !== undefined
      ? toManagementRouteObjects(overrideRoutes)
      : import.meta.env.VITE_MOCK_API === '1'
        ? buildDemoRoutes()
        : toManagementRouteObjects(managementRoutes);

  return [
    {
      element: <RootShell overrideManagementRoutes={overrideRoutes} />,
      children: [
        ...authRoutes,
        {
          element: <ProtectedShell />,
          children: [
            {
              element: <ProtectedContentGuard />,
              children: [
                ...featureRoutes,
                ...accountRoutes,
                ...(import.meta.env.VITE_MOCK_API !== '1' || overrideRoutes !== undefined
                  ? [
                      {
                        path: '/',
                        element: <Navigate to="/tai-khoan" replace />,
                        handle: { titleKey: 'nav:account' },
                      },
                    ]
                  : []),
                {
                  path: '*',
                  element: <NotFoundPage />,
                  handle: { titleKey: 'nav:notFound' },
                },
              ],
            },
          ],
        },
      ],
    },
  ];
}

export const appRoutes: RouteObject[] = buildAppRoutes();

export const router = createBrowserRouter(appRoutes);
