import { Center, Loader } from '@mantine/core';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { createBrowserRouter, Navigate, Outlet, useLocation, useMatches } from 'react-router';
import { AppLayout } from './layout/AppLayout';
import { KtvLayout } from './layout/KtvLayout';
import { NoAccessPage } from './pages/NoAccessPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { accountRoutes } from './routes/account';
import { approvalsRoutes } from './routes/approvals';
import { authRoutes } from './routes/auth';
import { coordRoutes } from './routes/coord';
import { ktvRoutes } from './routes/ktv';
import { canEnter, isKnownRoute } from './routes/route-access';
import { samplesRoutes } from './routes/samples';
import { landingFor } from './session/landing';
import { SessionProvider } from './session/SessionProvider';
import { useSession } from './session/useSession';
import { tokens } from './theme/tokens.gen';

interface RouteHandle {
  titleKey?: string;
}

function DocumentTitle() {
  const { t } = useTranslation(['common', 'nav']);
  const matches = useMatches();

  const titleKey = [...matches]
    .reverse()
    .map((m) => (m.handle as RouteHandle | undefined)?.titleKey)
    .find((k): k is string => typeof k === 'string');

  useEffect(() => {
    const appName = t('common:appName');
    if (titleKey) {
      document.title = `${t(titleKey)} – ${appName}`;
    } else {
      document.title = appName;
    }
  }, [t, titleKey]);

  return null;
}

function RootShell() {
  return (
    <SessionProvider>
      <DocumentTitle />
      <Outlet />
    </SessionProvider>
  );
}

function ProtectedShell() {
  const { me, roles, status } = useSession();
  const location = useLocation();

  if (status === 'loading') {
    return (
      <Center mih="100vh" bg={tokens.colors.background}>
        <Loader />
      </Center>
    );
  }

  if (status === 'anonymous' || !me) {
    const target = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to={`/dang-nhap?next=${encodeURIComponent(target)}`} replace />;
  }

  const isKtvRoute =
    location.pathname === '/viec-cua-toi' || location.pathname.startsWith('/viec-cua-toi/');
  const isKtvUser = landingFor(roles) === '/viec-cua-toi';
  const useKtvLayout = isKtvRoute || (location.pathname === '/tai-khoan' && isKtvUser);

  return useKtvLayout ? <KtvLayout /> : <AppLayout />;
}

function ProtectedContentGuard() {
  const { me } = useSession();
  const location = useLocation();

  if (!me) {
    return null;
  }

  if (!isKnownRoute(location.pathname)) {
    return <NotFoundPage />;
  }

  if (!canEnter(location.pathname, me)) {
    return <NoAccessPage />;
  }

  return <Outlet />;
}

export const router = createBrowserRouter([
  {
    element: <RootShell />,
    children: [
      ...authRoutes,
      {
        element: <ProtectedShell />,
        children: [
          {
            element: <ProtectedContentGuard />,
            children: [
              ...coordRoutes,
              ...ktvRoutes,
              ...approvalsRoutes,
              ...samplesRoutes,
              ...accountRoutes,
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
]);
