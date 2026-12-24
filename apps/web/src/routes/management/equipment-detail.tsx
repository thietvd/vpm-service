import { EquipmentDetailPage } from '../../pages/equipment/EquipmentDetailPage';
import type { ManagementRoute } from '../management';

/** Không có `nav`: mở từ danh sách thiết bị. */
const equipmentDetailRoutes: readonly ManagementRoute[] = [
  {
    path: '/thiet-bi/:id',
    component: EquipmentDetailPage,
    titleKey: 'nav:equipmentDetail',
    access: { permission: 'equipment.view' },
  },
];

export default equipmentDetailRoutes;
