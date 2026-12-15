import type { RouteObject } from 'react-router';
import { LoginPage } from '../pages/LoginPage';

export const authRoutes: RouteObject[] = [
  {
    path: '/dang-nhap',
    element: <LoginPage />,
    handle: { titleKey: 'nav:login' },
  },
];
