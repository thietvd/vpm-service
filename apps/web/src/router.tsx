import { Center, Loader } from '@mantine/core';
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
  const location = useLocation();
  const { me, status } = useSession();

  const routeTitleKey = [...matches]
    .reverse()
    .map((m) => (m.handle as RouteHandle | undefined)?.titleKey)
    .find((k): k is string => typeof k === 'string');

  let effectiveTitleKey = routeTitleKey;
  if (location.pathname === '/dang-nhap') {
    effectiveTitleKey = 'nav:login';
  } else if (status === 'authenticated' && me) {
    if (!isKnownRoute(location.pathname)) {
      effectiveTitleKey = 'nav:notFound';
    } else if (!canEnter(location.pathname, me)) {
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

function RootShell() {
  return (
    <SessionProvider>
      <DocumentTitle />
      <Outlet />
    </SessionProvider>
  );
}

export function ProtectedShell() {
  const { me, roles, status, endReason, endSeq, isLoggingOut, isRevalidating } = useSession();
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
    const target = `${location.pathname}${location.search}`;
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

  const isKtvRoute =
    location.pathname === '/viec-cua-toi' || location.pathname.startsWith('/viec-cua-toi/');
  const isKtvUser = landingFor(roles) === '/viec-cua-toi';
  const useKtvLayout = isKtvRoute || (location.pathname === '/tai-khoan' && isKtvUser);

  return useKtvLayout ? <KtvLayout /> : <AppLayout />;
}

function ProtectedContentGuard() {
  const { me, roles } = useSession();
  const location = useLocation();

  if (!me) {
    return null;
  }

  if (!isKnownRoute(location.pathname)) {
    return <NotFoundPage />;
  }

  if (!canEnter(location.pathname, me)) {
    // `/` là trang chủ điều phối; vai trò khác (KTV, người ký ngân hàng…) mở `/`
    // thì về trang đầu của vai trò mình thay vì báo "Không có quyền".
    const landing = landingFor(roles);
    if (location.pathname === '/' && landing !== '/') {
      return <Navigate to={landing} replace />;
    }
    return <NoAccessPage />;
  }

  return <Outlet />;
}

export const appRoutes: RouteObject[] = [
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
];

export const router = createBrowserRouter(appRoutes);
