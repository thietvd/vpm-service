import { IconSettings } from '@tabler/icons-react';
import { SettingsPage } from '../../pages/settings/SettingsPage';
import type { ManagementRoute } from '../management';

const settingsRoutes: readonly ManagementRoute[] = [
  {
    path: '/cau-hinh',
    component: SettingsPage,
    titleKey: 'nav:settings',
    access: { permission: 'settings.manage' },
    nav: {
      order: 80,
      labelKey: 'nav:settings',
      icon: IconSettings,
    },
  },
];

export default settingsRoutes;
