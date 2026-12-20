import { IconListDetails, IconSettings } from '@tabler/icons-react';
import { CatalogPage } from '../../pages/settings/CatalogPage';
import { SettingsPage } from '../../pages/settings/SettingsPage';
import type { ManagementRoute } from '../management';

const settingsRoutes: readonly ManagementRoute[] = [
  {
    path: '/danh-muc',
    component: CatalogPage,
    titleKey: 'nav:catalog',
    access: { permission: 'catalog.manage' },
    nav: {
      order: 70,
      labelKey: 'nav:catalog',
      icon: IconListDetails,
    },
  },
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
