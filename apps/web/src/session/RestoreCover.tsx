import { Alert, Button, Loader, Paper, Stack, Text } from '@mantine/core';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import './restore-cover.css';

export interface RestoreCoverProps {
  errorCode: string | null;
  onRetry: () => void;
}

export function RestoreCover({ errorCode, onRetry }: RestoreCoverProps) {
  const { t } = useTranslation(['common', 'errors']);

  if (typeof document === 'undefined') {
    return null;
  }

  const translatedError =
    errorCode !== null ? t(`errors:${errorCode}`, { defaultValue: t('errors:UNKNOWN') }) : null;

  return createPortal(
    <div className="vpm-restore-cover" role="status" aria-live="polite">
      {translatedError !== null ? (
        <Paper p="xl" withBorder maw={440} w="100%">
          <Stack gap="md">
            <Alert color="red" role="alert">
              <Text size="sm">{translatedError}</Text>
            </Alert>
            <Button type="button" className="vpm-touch-control" onClick={onRetry}>
              {t('common:retry')}
            </Button>
          </Stack>
        </Paper>
      ) : (
        <Stack align="center" gap="md">
          <Loader data-testid="restore-cover-spinner" />
          <Text size="sm">{t('common:restoreChecking')}</Text>
        </Stack>
      )}
    </div>,
    document.body,
  );
}
