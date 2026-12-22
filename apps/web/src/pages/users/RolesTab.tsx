import { Stack, Text } from '@mantine/core';
import type { RoleDto } from '@vpm/shared';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ListStates } from '../../components/admin/ListStates';
import {
  ResponsiveRecords,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { useListRoles } from '../../queries/roles';
import { tokens } from '../../theme/tokens.gen';
import { formatUserDateTime, roleDisplayName } from './user-helpers';

export function RolesTab() {
  const { t, i18n } = useTranslation(['users', 'common', 'errors']);
  const language = i18n.language;
  const rolesQuery = useListRoles();
  const roles = rolesQuery.data ?? [];

  const columns = useMemo<ResponsiveRecordColumn<RoleDto>[]>(
    () => [
      {
        key: 'name',
        header: t('users:roles.columns.name'),
        mobile: 'title',
        render: (role) => roleDisplayName(role, language),
      },
      {
        key: 'code',
        header: t('users:roles.columns.code'),
        mobile: 'meta',
        render: (role) => role.code,
      },
      {
        key: 'permissions',
        header: t('users:roles.columns.permissions'),
        mobile: 'meta',
        render: (role) => t('users:roles.permissionCount', { count: role.permissions.length }),
      },
      {
        key: 'updated_at',
        header: t('users:roles.columns.updated_at'),
        mobile: 'meta',
        render: (role) => formatUserDateTime(role.updated_at, t('users:emptyValue')),
      },
    ],
    [t, language],
  );

  return (
    <Stack gap="md">
      {rolesQuery.isSuccess ? (
        <Text size="sm" c={tokens.colors.muted} data-testid="roles-total">
          {t('users:roles.summaryCount', { count: roles.length })}
        </Text>
      ) : null}
      <ListStates
        isLoading={rolesQuery.isPending}
        error={rolesQuery.error}
        onRetry={() => void rolesQuery.refetch()}
        isEmpty={roles.length === 0}
        emptyMessage={t('users:roles.empty')}
      >
        <ResponsiveRecords
          records={roles}
          getKey={(role) => role.id}
          getTestId={(role) => `role-row-${role.id}`}
          columns={columns}
        />
      </ListStates>
    </Stack>
  );
}
