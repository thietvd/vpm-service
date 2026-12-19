import { IconHistory } from '@tabler/icons-react';
import { AuditLogPage } from '../../pages/audit/AuditLogPage';
import type { ManagementRoute } from '../management';

const auditRoutes: readonly ManagementRoute[] = [
  {
    path: '/nhat-ky',
    component: AuditLogPage,
    titleKey: 'nav:audit',
    access: { permission: 'audit.view' },
    nav: {
      order: 110,
      labelKey: 'nav:audit',
      icon: IconHistory,
    },
  },
];

export default auditRoutes;
