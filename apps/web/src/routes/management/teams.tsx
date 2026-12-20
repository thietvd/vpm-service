import { IconSitemap, IconUsersGroup } from '@tabler/icons-react';
import { StationsPage } from '../../pages/stations/StationsPage';
import { TeamsPage } from '../../pages/teams/TeamsPage';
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
  {
    path: '/nhom-ktv',
    component: TeamsPage,
    titleKey: 'nav:teams',
    access: { permission: 'team.manage' },
    nav: {
      order: 55,
      labelKey: 'nav:teams',
      icon: IconUsersGroup,
    },
  },
];

export default teamsRoutes;
