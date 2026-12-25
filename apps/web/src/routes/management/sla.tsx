import { IconCalendarTime, IconClockCheck } from '@tabler/icons-react';
import { CalendarsPage } from '../../pages/sla/CalendarsPage';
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
  {
    path: '/lich-lam-viec',
    component: CalendarsPage,
    titleKey: 'nav:calendars',
    access: { permission: 'sla.manage' },
    nav: {
      order: 100,
      labelKey: 'nav:calendars',
      icon: IconCalendarTime,
    },
  },
];

export default slaRoutes;
