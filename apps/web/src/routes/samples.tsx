import type { RouteObject } from 'react-router';
import { CustomersPage } from '../pages/samples/CustomersPage';
import { EquipmentPage } from '../pages/samples/EquipmentPage';
import { ReportsPage } from '../pages/samples/ReportsPage';
import { SlaPage } from '../pages/samples/SlaPage';
import { UsersPage } from '../pages/samples/UsersPage';

export const samplesRoutes: RouteObject[] = [
  {
    path: '/khach-hang',
    element: <CustomersPage />,
    handle: { titleKey: 'nav:customers' },
  },
  {
    path: '/thiet-bi',
    element: <EquipmentPage />,
    handle: { titleKey: 'nav:equipment' },
  },
  {
    path: '/bao-cao',
    element: <ReportsPage />,
    handle: { titleKey: 'nav:reports' },
  },
  {
    path: '/nguoi-dung',
    element: <UsersPage />,
    handle: { titleKey: 'nav:users' },
  },
  {
    path: '/sla',
    element: <SlaPage />,
    handle: { titleKey: 'nav:sla' },
  },
];
