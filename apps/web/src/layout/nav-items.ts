import type { Permission, RoleCode } from '@vpm/shared';
import {
  IconBuildingBank,
  IconChartBar,
  IconChecklist,
  IconClipboardCheck,
  IconClockCheck,
  IconDeviceDesktop,
  IconHome,
  IconMail,
  IconSignature,
  IconTicket,
  IconUserCircle,
  IconUsers,
} from '@tabler/icons-react';
import type { ComponentType } from 'react';

export interface NavItem {
  key: string;
  path: string;
  labelKey: string;
  icon: ComponentType<{ size?: number | string }>;
  access: {
    roles?: RoleCode[];
    permission?: Permission;
  };
}

export const NAV_ITEMS: NavItem[] = [
  {
    key: 'home',
    path: '/',
    labelKey: 'nav:home',
    icon: IconHome,
    access: { roles: ['ADMIN', 'COORD'] },
  },
  {
    key: 'inbox',
    path: '/hop-thu',
    labelKey: 'nav:inbox',
    icon: IconMail,
    access: { roles: ['ADMIN', 'COORD'] },
  },
  {
    key: 'tickets',
    path: '/ticket',
    labelKey: 'nav:tickets',
    icon: IconTicket,
    access: { roles: ['ADMIN', 'COORD'] },
  },
  {
    key: 'my-tickets',
    path: '/viec-cua-toi',
    labelKey: 'nav:myTickets',
    icon: IconChecklist,
    access: { roles: ['ENG', 'TEAM_LEAD'] },
  },
  {
    key: 'approvals',
    path: '/cho-duyet',
    labelKey: 'nav:approvals',
    icon: IconClipboardCheck,
    access: { roles: ['COORD'] },
  },
  {
    key: 'bank-sign',
    path: '/ky-xac-nhan',
    labelKey: 'nav:bankSign',
    icon: IconSignature,
    access: { roles: ['CUSTOMER_SIGNER'] },
  },
  {
    key: 'customers',
    path: '/khach-hang',
    labelKey: 'nav:customers',
    icon: IconBuildingBank,
    access: { permission: 'customer.view' },
  },
  {
    key: 'equipment',
    path: '/thiet-bi',
    labelKey: 'nav:equipment',
    icon: IconDeviceDesktop,
    access: { permission: 'equipment.view' },
  },
  {
    key: 'reports',
    path: '/bao-cao',
    labelKey: 'nav:reports',
    icon: IconChartBar,
    access: { roles: ['ADMIN', 'COORD'] },
  },
  {
    key: 'users',
    path: '/nguoi-dung',
    labelKey: 'nav:users',
    icon: IconUsers,
    access: { permission: 'user.manage' },
  },
  {
    key: 'sla',
    path: '/sla',
    labelKey: 'nav:sla',
    icon: IconClockCheck,
    access: { permission: 'sla.manage' },
  },
  {
    key: 'account',
    path: '/tai-khoan',
    labelKey: 'nav:account',
    icon: IconUserCircle,
    access: {},
  },
];
