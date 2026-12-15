import type { RouteObject } from 'react-router';
import { MyTicketDetailPage } from '../pages/ktv/MyTicketDetailPage';
import { MyTicketsPage } from '../pages/ktv/MyTicketsPage';

export const ktvRoutes: RouteObject[] = [
  {
    path: '/viec-cua-toi',
    element: <MyTicketsPage />,
    handle: { titleKey: 'nav:myTickets' },
  },
  {
    path: '/viec-cua-toi/:id',
    element: <MyTicketDetailPage />,
    handle: { titleKey: 'nav:myTicketDetail' },
  },
];
