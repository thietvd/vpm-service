import { IconUsers } from '@tabler/icons-react';
import { UsersPage } from '../../pages/users/UsersPage';
import type { ManagementRoute } from '../management';

const usersRoutes: readonly ManagementRoute[] = [
  {
    path: '/nguoi-dung',
    component: UsersPage,
    titleKey: 'nav:users',
    access: { anyOfPermissions: ['user.manage', 'role.manage'] },
    nav: {
      order: 40,
      labelKey: 'nav:users',
      icon: IconUsers,
    },
  },
];

export default usersRoutes;
