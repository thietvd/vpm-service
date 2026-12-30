import {
  IconActivity,
  IconChecklist,
  IconInbox,
  IconMail,
  IconTemplate,
} from '@tabler/icons-react';
import { EmailReviewsPage } from '../../pages/email-reviews/EmailReviewsPage';
import { EmailTemplateDetailPage } from '../../pages/email-templates/EmailTemplateDetailPage';
import { EmailTemplatesPage } from '../../pages/email-templates/EmailTemplatesPage';
import { EmailDetailPage } from '../../pages/mailbox/EmailDetailPage';
import { EmailHealthPage } from '../../pages/mailbox/EmailHealthPage';
import { EmailQueuePage } from '../../pages/mailbox/EmailQueuePage';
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
        {
          path: '/hang-doi-thu',
          component: EmailQueuePage,
          titleKey: 'nav:mailboxQueue',
          access: { permission: 'email.handle' },
          nav: {
            order: 6,
            labelKey: 'nav:mailboxQueue',
            icon: IconInbox,
          },
        },
        {
          path: '/kiem-tra-doc-thu',
          component: EmailReviewsPage,
          titleKey: 'nav:emailReviews',
          access: { permission: 'email.handle' },
          nav: {
            order: 7,
            labelKey: 'nav:emailReviews',
            icon: IconChecklist,
          },
        },
        {
          path: '/mau-email',
          component: EmailTemplatesPage,
          titleKey: 'nav:emailTemplates',
          access: { permission: 'email_template.manage' },
          nav: {
            order: 102,
            labelKey: 'nav:emailTemplates',
            icon: IconTemplate,
          },
        },
        {
          path: '/mau-email/:id',
          component: EmailTemplateDetailPage,
          titleKey: 'nav:emailTemplateDetail',
          access: { permission: 'email_template.manage' },
        },
        {
          path: '/giam-sat-thu',
          component: EmailHealthPage,
          titleKey: 'nav:emailHealth',
          access: { permission: 'email_template.manage' },
          nav: {
            order: 104,
            labelKey: 'nav:emailHealth',
            icon: IconActivity,
          },
        },
      ];

export default mailboxRoutes;
