import type { RouteObject } from 'react-router';
import { PlaceholderPage } from '../pages/PlaceholderPage';

export const samplesRoutes: RouteObject[] = [
  {
    path: '/khach-hang',
    element: <PlaceholderPage titleKey="nav:customers" />,
    handle: { titleKey: 'nav:customers' },
  },
  {
    path: '/thiet-bi',
    element: <PlaceholderPage titleKey="nav:equipment" />,
    handle: { titleKey: 'nav:equipment' },
  },
  {
    path: '/bao-cao',
    element: <PlaceholderPage titleKey="nav:reports" />,
    handle: { titleKey: 'nav:reports' },
  },
  {
    path: '/nguoi-dung',
    element: <PlaceholderPage titleKey="nav:users" />,
    handle: { titleKey: 'nav:users' },
  },
  {
    path: '/sla',
    element: <PlaceholderPage titleKey="nav:sla" />,
    handle: { titleKey: 'nav:sla' },
  },
];
