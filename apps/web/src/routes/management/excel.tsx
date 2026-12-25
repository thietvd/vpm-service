import { IconFileSpreadsheet } from '@tabler/icons-react';
import { ExcelImportPage } from '../../pages/excel/ExcelImportPage';
import type { ManagementRoute } from '../management';

const excelRoutes: readonly ManagementRoute[] = [
  {
    path: '/thiet-bi/nhap',
    component: ExcelImportPage,
    titleKey: 'nav:equipmentImport',
    access: { permission: 'equipment.manage' },
    nav: {
      order: 30,
      labelKey: 'nav:equipmentImport',
      icon: IconFileSpreadsheet,
    },
  },
];

export default excelRoutes;
