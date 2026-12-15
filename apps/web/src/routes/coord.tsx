import type { RouteObject } from 'react-router';
import { EmailListPage } from '../pages/emails/EmailListPage';
import { HomePage } from '../pages/home/HomePage';
import { TicketCreatePage } from '../pages/tickets/TicketCreatePage';
import { TicketDetailPage } from '../pages/tickets/TicketDetailPage';
import { TicketListPage } from '../pages/tickets/TicketListPage';

export const coordRoutes: RouteObject[] = [
  {
    path: '/',
    element: <HomePage />,
    handle: { titleKey: 'nav:home' },
  },
  {
    path: '/hop-thu',
    element: <EmailListPage />,
    handle: { titleKey: 'nav:inbox' },
  },
  {
    path: '/ticket',
    element: <TicketListPage />,
    handle: { titleKey: 'nav:tickets' },
  },
  {
    path: '/ticket/moi',
    element: <TicketCreatePage />,
    handle: { titleKey: 'nav:ticketNew' },
  },
  {
    path: '/ticket/:id',
    element: <TicketDetailPage />,
    handle: { titleKey: 'nav:ticketDetail' },
  },
];
