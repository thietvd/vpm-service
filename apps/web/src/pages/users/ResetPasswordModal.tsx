import { Stack, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { translateApiError } from '../../i18n/api-error';
import { tokens } from '../../theme/tokens.gen';

export interface ResetPasswordTarget {
  id: number;
  username: string;
  full_name: string;
  openSeq: number;
  scope: number;
}

export interface ResetPasswordModalProps {
  target: ResetPasswordTarget;
  isSubmitting: boolean;
  submitError: unknown;
  onClose: () => void;
  onConfirm: () => void;
}

export function ResetPasswordModal({
  target,
  isSubmitting,
  submitError,
  onClose,
  onConfirm,
}: ResetPasswordModalProps) {
  const { t } = useTranslation(['users', 'common', 'errors']);
  return (
    <FormModalShell
      opened
      title={t('users:users.reset.title')}
      isSubmitting={isSubmitting}
      submitLabel={isSubmitting ? t('users:users.reset.sending') : t('users:users.reset.confirm')}
      cancelLabel={t('users:users.actions.cancel')}
      generalError={
        submitError !== null && submitError !== undefined ? translateApiError(t, submitError) : null
      }
      onClose={onClose}
      onSubmit={onConfirm}
    >
      <Stack gap="xs">
        <Text style={{ overflowWrap: 'anywhere' }}>
          {t('users:users.reset.body', { name: target.full_name, username: target.username })}
        </Text>
        <Text size="sm" c={tokens.colors.muted}>
          {t('users:users.reset.consequence')}
        </Text>
      </Stack>
    </FormModalShell>
  );
}
