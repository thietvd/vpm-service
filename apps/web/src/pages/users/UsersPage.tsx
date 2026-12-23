import { Stack, Tabs, Text, Title } from '@mantine/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { RolesTab } from './RolesTab';
import { UsersTab } from './UsersTab';

type TabKey = 'users' | 'roles';

export function UsersPage() {
  const { t } = useTranslation('users');
  const { can } = useSession();
  const [selected, setSelected] = useState<TabKey | null>(null);

  const allowed: TabKey[] = [];
  if (can('user.manage')) {
    allowed.push('users');
  }
  if (can('role.manage')) {
    allowed.push('roles');
  }
  const active = selected !== null && allowed.includes(selected) ? selected : (allowed[0] ?? null);

  return (
    <Stack gap="lg">
      <Stack gap={4} style={{ minWidth: 0 }}>
        <Title order={1}>{t('title')}</Title>
        <Text size="sm" c={tokens.colors.muted}>
          {t('subtitle')}
        </Text>
      </Stack>

      <Tabs
        value={active}
        keepMounted={false}
        classNames={{ tab: 'vpm-touch-control' }}
        onChange={(value) => setSelected(value as TabKey | null)}
      >
        <Tabs.List aria-label={t('tabs.label')}>
          {allowed.map((key) => (
            <Tabs.Tab key={key} value={key}>
              {t(`tabs.${key}`)}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {allowed.includes('users') ? (
          <Tabs.Panel value="users" pt="lg">
            <UsersTab />
          </Tabs.Panel>
        ) : null}
        {allowed.includes('roles') ? (
          <Tabs.Panel value="roles" pt="lg">
            <RolesTab />
          </Tabs.Panel>
        ) : null}
      </Tabs>
    </Stack>
  );
}
