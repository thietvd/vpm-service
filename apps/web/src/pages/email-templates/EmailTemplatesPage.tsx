import { Stack, Text, Title } from '@mantine/core';
import { IconListDetails } from '@tabler/icons-react';
import type { EmailTemplateDto } from '@vpm/shared';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ListStates } from '../../components/admin/ListStates';
import {
  ResponsiveRecords,
  type ResponsiveRecordAction,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { emailTemplatesKeys, useListEmailTemplates } from '../../queries/email-templates';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { formatUserDateTime } from '../users/user-helpers';
import { EmailModeBadge } from './EmailModeBadge';

export function EmailTemplatesPage() {
  const { t } = useTranslation('mailbox');
  const navigate = useNavigate();
  const { me } = useSession();

  const denied = useDeniedQuery(emailTemplatesKeys.list(me?.id ?? null));
  const templatesQuery = useListEmailTemplates(denied.deniedError === null);
  const source = toSourceState(templatesQuery, denied);
  const templates = source.data ?? [];

  const columns = useMemo<ResponsiveRecordColumn<EmailTemplateDto>[]>(
    () => [
      {
        key: 'name',
        header: t('templates.fields.name'),
        mobile: 'title',
        render: (template) => template.name,
      },
      {
        key: 'customer',
        header: t('templates.fields.customer'),
        mobile: 'meta',
        render: (template) => template.customer.name,
      },
      {
        key: 'senders',
        header: t('templates.fields.senders'),
        mobile: 'meta',
        render: (template) => template.definition.condition.sender.join(', '),
      },
      {
        key: 'mode',
        header: t('templates.fields.mode'),
        mobile: 'meta',
        render: (template) => <EmailModeBadge mode={template.mode} />,
      },
      {
        key: 'version',
        header: t('templates.fields.version'),
        mobile: 'meta',
        render: (template) => template.version,
      },
      {
        key: 'updated_at',
        header: t('templates.fields.updatedAt'),
        mobile: 'meta',
        render: (template) => formatUserDateTime(template.updated_at, t('emptyValue')),
      },
    ],
    [t],
  );

  const rowActions: ResponsiveRecordAction<EmailTemplateDto>[] = [
    {
      key: 'open',
      label: t('templates.list.open'),
      ariaLabel: (template) => t('templates.list.openTemplate', { name: template.name }),
      icon: <IconListDetails size={14} aria-hidden="true" />,
      onClick: (template) => void navigate(`/mau-email/${template.id}`),
    },
  ];

  return (
    <Stack gap="lg">
      <Stack gap={4}>
        <Title order={1}>{t('templates.list.title')}</Title>
        <Text size="sm" c={tokens.colors.muted}>
          {t('templates.list.subtitle')}
        </Text>
      </Stack>
      <ListStates
        isLoading={source.isPending}
        error={denied.deniedError ?? templatesQuery.error}
        onRetry={source.retry}
        isEmpty={templates.length === 0}
        emptyMessage={t('templates.list.empty')}
      >
        <ResponsiveRecords
          records={templates}
          getKey={(template) => template.id}
          getTestId={(template) => `email-template-row-${template.id}`}
          columns={columns}
          actions={rowActions}
          actionsHeader={t('templates.list.actionsHeader')}
          minTableWidth={960}
        />
      </ListStates>
    </Stack>
  );
}
