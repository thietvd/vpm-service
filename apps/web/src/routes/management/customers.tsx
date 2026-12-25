import { IconBuildingBank } from '@tabler/icons-react';
import { CustomerDetailPage } from '../../pages/customers/CustomerDetailPage';
import { CustomersPage } from '../../pages/customers/CustomersPage';
import type { ManagementRoute } from '../management';

const customersRoutes: readonly ManagementRoute[] = [
  {
    path: '/khach-hang',
    component: CustomersPage,
    titleKey: 'nav:customers',
    access: { permission: 'customer.view' },
    nav: {
      order: 10,
      labelKey: 'nav:customers',
      icon: IconBuildingBank,
    },
  },
  {
    path: '/khach-hang/:id',
    component: CustomerDetailPage,
    titleKey: 'nav:customerDetail',
    access: { permission: 'customer.view' },
  },
];

export default customersRoutes;
