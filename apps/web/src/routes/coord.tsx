import type { RouteObject } from 'react-router';
import { PlaceholderPage } from '../pages/PlaceholderPage';

export const coordRoutes: RouteObject[] = [
  {
    path: '/',
    element: <PlaceholderPage titleKey="nav:home" />,
    handle: { titleKey: 'nav:home' },
  },
  {
    path: '/hop-thu',
    element: <PlaceholderPage titleKey="nav:inbox" />,
    handle: { titleKey: 'nav:inbox' },
  },
  {
    path: '/ticket',
    element: <PlaceholderPage titleKey="nav:tickets" />,
    handle: { titleKey: 'nav:tickets' },
  },
  {
    path: '/ticket/moi',
    element: <PlaceholderPage titleKey="nav:ticketNew" />,
    handle: { titleKey: 'nav:ticketNew' },
  },
  {
    path: '/ticket/:id',
    element: <PlaceholderPage titleKey="nav:ticketDetail" />,
    handle: { titleKey: 'nav:ticketDetail' },
  },
];
