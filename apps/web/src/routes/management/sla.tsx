import { IconClockCheck } from '@tabler/icons-react';
import { SlaLevelsPage } from '../../pages/sla/SlaLevelsPage';
import type { ManagementRoute } from '../management';

const slaRoutes: readonly ManagementRoute[] = [
  {
    path: '/sla',
    component: SlaLevelsPage,
    titleKey: 'nav:sla',
    access: { permission: 'sla.manage' },
    nav: {
      order: 90,
      labelKey: 'nav:sla',
      icon: IconClockCheck,
    },
  },
];

export default slaRoutes;
