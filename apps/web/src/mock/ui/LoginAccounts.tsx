import { Alert, Badge, Code, Group, Paper, Stack, Text, UnstyledButton } from '@mantine/core';
import { IconArrowRight, IconInfoCircle } from '@tabler/icons-react';
import { ApiRequestError } from '@vpm/api-client';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { DEMO_PASSWORD, MOCK_ACCOUNTS } from '../db/accounts';

export default function LoginAccounts() {
  const { t } = useTranslation(['demo', 'errors']);
  const { signIn } = useSession();
  const [pendingUser, setPendingUser] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const handleQuickLogin = async (username: string) => {
    setPendingUser(username);
    setErrorCode(null);
    try {
      await signIn({ username, password: DEMO_PASSWORD });
    } catch (err: unknown) {
      if (err instanceof ApiRequestError) {
        setErrorCode(err.code);
      } else {
        setErrorCode('UNKNOWN');
      }
    } finally {
      setPendingUser(null);
    }
  };

  return (
    <Paper
      withBorder
      p="lg"
      radius="lg"
      bg={tokens.colors.surface}
      style={{ borderColor: tokens.colors.border }}
    >
      <Stack gap="md">
        <Group justify="space-between" align="center" wrap="wrap" gap="xs">
          <Text fw={tokens.typography['title-md'].fontWeight} size="md">
            {t('demo:loginAccounts.title')}
          </Text>
          <Text size="xs" c={tokens.colors.muted}>
            {t('demo:loginAccounts.clickHint')}
          </Text>
        </Group>

        <Alert
          variant="light"
          role="note"
          icon={<IconInfoCircle size={18} />}
          styles={{
            root: {
              backgroundColor: tokens.colors['info-soft'],
              color: tokens.colors.info,
            },
            message: {
              color: tokens.colors.info,
            },
            icon: {
              color: tokens.colors.info,
            },
          }}
        >
          {t('demo:loginAccounts.hint')}
        </Alert>

        <Group justify="space-between" align="center" wrap="wrap" gap="xs">
          <Text size="xs" c={tokens.colors.muted}>
            {t('demo:loginAccounts.passwordLabel')}
          </Text>
          <Code>{DEMO_PASSWORD}</Code>
        </Group>

        {errorCode && (
          <Alert color="red" role="alert">
            {t(`errors:${errorCode}`, { defaultValue: t('errors:UNKNOWN') })}
          </Alert>
        )}

        <Stack gap="xs">
          {MOCK_ACCOUNTS.map((acc) => {
            const isBusy = pendingUser === acc.user.username;
            return (
              <UnstyledButton
                key={acc.user.username}
                type="button"
                data-demo-account={acc.user.username}
                disabled={pendingUser !== null}
                onClick={() => {
                  void handleQuickLogin(acc.user.username);
                }}
                style={{
                  width: '100%',
                  minHeight: tokens.spacing['touch-target'],
                  padding: `${tokens.spacing.sm} ${tokens.spacing.md}`,
                  borderRadius: tokens.rounded.md,
                  border: `1px solid ${tokens.colors.border}`,
                  backgroundColor: isBusy ? tokens.colors['primary-soft'] : tokens.colors.surface,
                  cursor: pendingUser !== null ? 'wait' : 'pointer',
                  transition: `background-color ${tokens.motion.fast.duration} ${tokens.motion.fast.timingFunction}`,
                }}
              >
                <Group justify="space-between" wrap="nowrap" gap="sm">
                  <Stack gap={0} style={{ minWidth: 0 }}>
                    <Group gap="xs" wrap="wrap">
                      <Text fw={tokens.typography['label-md'].fontWeight} size="sm">
                        {acc.user.full_name}
                      </Text>
                      <Badge variant="light" size="xs" radius="xl" tt="none">
                        {acc.user.username}
                      </Badge>
                    </Group>
                    <Text size="xs" c={tokens.colors.muted}>
                      {t(`demo:loginAccounts.scopes.${acc.user.username}`)}
                    </Text>
                  </Stack>
                  <IconArrowRight
                    size={16}
                    color={tokens.colors.primary}
                    style={{ flexShrink: 0 }}
                  />
                </Group>
              </UnstyledButton>
            );
          })}
        </Stack>
      </Stack>
    </Paper>
  );
}
