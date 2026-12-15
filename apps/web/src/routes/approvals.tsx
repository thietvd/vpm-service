import type { RouteObject } from 'react-router';
import { ApprovalDetailPage } from '../pages/approvals/ApprovalDetailPage';
import { ApprovalListPage } from '../pages/approvals/ApprovalListPage';
import { BankSignDetailPage } from '../pages/bank/BankSignDetailPage';
import { BankSignListPage } from '../pages/bank/BankSignListPage';

export const approvalsRoutes: RouteObject[] = [
  {
    path: '/cho-duyet',
    element: <ApprovalListPage />,
    handle: { titleKey: 'nav:approvals' },
  },
  {
    path: '/cho-duyet/:id',
    element: <ApprovalDetailPage />,
    handle: { titleKey: 'nav:approvalDetail' },
  },
  {
    path: '/ky-xac-nhan',
    element: <BankSignListPage />,
    handle: { titleKey: 'nav:bankSign' },
  },
  {
    path: '/ky-xac-nhan/:id',
    element: <BankSignDetailPage />,
    handle: { titleKey: 'nav:bankSignDetail' },
  },
];
