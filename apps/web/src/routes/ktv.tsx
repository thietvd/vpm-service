import type { RouteObject } from 'react-router';
import { PlaceholderPage } from '../pages/PlaceholderPage';

export const ktvRoutes: RouteObject[] = [
  {
    path: '/viec-cua-toi',
    element: <PlaceholderPage titleKey="nav:myTickets" />,
    handle: { titleKey: 'nav:myTickets' },
  },
  {
    path: '/viec-cua-toi/:id',
    element: <PlaceholderPage titleKey="nav:myTicketDetail" />,
    handle: { titleKey: 'nav:myTicketDetail' },
  },
];
