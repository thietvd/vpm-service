import { IconMail } from '@tabler/icons-react';
import { EmailDetailPage } from '../../pages/mailbox/EmailDetailPage';
import { MailboxPage } from '../../pages/mailbox/MailboxPage';
import type { ManagementRoute } from '../management';

// Bản mẫu có hộp thư riêng ở cùng đường dẫn (`routes/coord.tsx`).
const mailboxRoutes: readonly ManagementRoute[] =
  import.meta.env.VITE_MOCK_API === '1'
    ? []
    : [
        {
          path: '/hop-thu',
          component: MailboxPage,
          titleKey: 'nav:mailbox',
          access: { permission: 'email.handle' },
          nav: {
            order: 5,
            labelKey: 'nav:mailbox',
            icon: IconMail,
          },
        },
        {
          path: '/hop-thu/:id',
          component: EmailDetailPage,
          titleKey: 'nav:mailboxDetail',
          access: { permission: 'email.handle' },
        },
      ];

export default mailboxRoutes;
