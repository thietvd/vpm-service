import type { RouteObject } from 'react-router';
import { PlaceholderPage } from '../pages/PlaceholderPage';

export const approvalsRoutes: RouteObject[] = [
  {
    path: '/cho-duyet',
    element: <PlaceholderPage titleKey="nav:approvals" />,
    handle: { titleKey: 'nav:approvals' },
  },
  {
    path: '/cho-duyet/:id',
    element: <PlaceholderPage titleKey="nav:approvalDetail" />,
    handle: { titleKey: 'nav:approvalDetail' },
  },
  {
    path: '/ky-xac-nhan',
    element: <PlaceholderPage titleKey="nav:bankSign" />,
    handle: { titleKey: 'nav:bankSign' },
  },
  {
    path: '/ky-xac-nhan/:id',
    element: <PlaceholderPage titleKey="nav:bankSignDetail" />,
    handle: { titleKey: 'nav:bankSignDetail' },
  },
];
