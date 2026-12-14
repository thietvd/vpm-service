import { Alert, Button, Group, Text } from '@mantine/core';
import { IconAlertCircle } from '@tabler/icons-react';
import { ApiRequestError } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { tokens } from '../theme/tokens.gen';

export interface ErrorStateProps {
  error: unknown;
  onRetry: () => void;
}

export function ErrorState({ error, onRetry }: ErrorStateProps) {
  const { t } = useTranslation(['errors', 'common']);

  const code = error instanceof ApiRequestError ? error.code : 'UNKNOWN';
  const message = t(`errors:${code}`, {
    defaultValue: t('errors:UNKNOWN'),
  });
  const alertToken = tokens.components['alert-danger'];

  return (
    <Alert
      role="alert"
      radius="md"
      icon={<IconAlertCircle size={18} stroke={2} aria-hidden="true" />}
      styles={{
        root: {
          backgroundColor: alertToken.backgroundColor,
          color: alertToken.textColor,
          borderRadius: alertToken.rounded,
          padding: alertToken.padding,
        },
        message: {
          color: alertToken.textColor,
        },
        icon: {
          color: alertToken.textColor,
        },
      }}
    >
      <Group justify="space-between" align="center" wrap="wrap" gap="sm">
        <Text size="sm" style={{ color: alertToken.textColor }}>
          {message}
        </Text>
        <Button variant="default" className="vpm-touch-control" onClick={onRetry}>
          {t('common:retry')}
        </Button>
      </Group>
    </Alert>
  );
}
