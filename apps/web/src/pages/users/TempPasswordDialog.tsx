import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useTranslation } from 'react-i18next';
import { tokens } from '../../theme/tokens.gen';

export interface TempPasswordDialogProps {
  username: string;
  password: string;
  onClose: () => void;
}

/** Mật khẩu chỉ hiện ở đây. Chỉ đóng bằng nút, để không mất vì bấm nhầm. */
export function TempPasswordDialog({ username, password, onClose }: TempPasswordDialogProps) {
  const { t } = useTranslation('users');
  const isDesktop = useMediaQuery('(min-width: 48em)', false, { getInitialValueInEffect: false });

  return (
    <Modal
      opened
      onClose={onClose}
      title={t('users.secret.title')}
      centered
      radius="lg"
      size={isDesktop ? 'md' : 'calc(100vw - 2rem)'}
      withCloseButton={false}
      closeOnEscape={false}
      closeOnClickOutside={false}
    >
      <Stack gap="md">
        <Text size="sm">{t('users.secret.body')}</Text>
        <Stack gap={2}>
          <Text size="xs" c={tokens.colors.muted}>
            {t('users.secret.account')}
          </Text>
          <Text style={{ overflowWrap: 'anywhere' }}>{username}</Text>
        </Stack>
        <Stack gap={2}>
          <Text size="xs" c={tokens.colors.muted}>
            {t('users.secret.value')}
          </Text>
          <Text
            data-testid="temp-password"
            ff="monospace"
            size="lg"
            fw={tokens.typography['label-md'].fontWeight}
            translate="no"
            style={{ overflowWrap: 'anywhere', userSelect: 'all' }}
          >
            {password}
          </Text>
        </Stack>
        <Group justify="flex-end">
          <Button type="button" className="vpm-touch-control" onClick={onClose}>
            {t('users.secret.close')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
