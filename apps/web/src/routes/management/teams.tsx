import { IconSitemap } from '@tabler/icons-react';
import { StationsPage } from '../../pages/stations/StationsPage';
import type { ManagementRoute } from '../management';

const teamsRoutes: readonly ManagementRoute[] = [
  {
    path: '/tram',
    component: StationsPage,
    titleKey: 'nav:stations',
    access: { permission: 'station.manage' },
    nav: {
      order: 50,
      labelKey: 'nav:stations',
      icon: IconSitemap,
    },
  },
  // Task 7B (AD-06 /nhom-ktv) will be appended here.
];

export default teamsRoutes;
