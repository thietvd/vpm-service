import { IconDeviceDesktop } from '@tabler/icons-react';
import { EquipmentListPage } from '../../pages/equipment/EquipmentListPage';
import type { ManagementRoute } from '../management';

const equipmentRoutes: readonly ManagementRoute[] = [
  {
    path: '/thiet-bi',
    component: EquipmentListPage,
    titleKey: 'nav:equipment',
    access: { permission: 'equipment.view' },
    nav: {
      order: 20,
      labelKey: 'nav:equipment',
      icon: IconDeviceDesktop,
    },
  },
];

export default equipmentRoutes;
