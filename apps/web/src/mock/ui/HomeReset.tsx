import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { IconRefresh } from '@tabler/icons-react';
import { ApiRequestError } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { tokens } from '../../theme/tokens.gen';
import { useDemoSession } from './useDemoSession';

export default function HomeReset() {
  const [opened, { open, close }] = useDisclosure(false);
  const { t } = useTranslation(['demo', 'errors']);
  const { resetDemo, isResetting } = useDemoSession();

  const handleConfirm = async () => {
    try {
      await resetDemo();
      close();
      notifications.show({
        color: 'green',
        message: t('demo:homeReset.success'),
      });
    } catch (err: unknown) {
      const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
      notifications.show({
        color: 'red',
        message: t(`errors:${code}`, { defaultValue: t('errors:UNKNOWN') }),
      });
    }
  };

  return (
    <>
      <Button
        variant="default"
        leftSection={<IconRefresh size={16} aria-hidden="true" />}
        onClick={open}
        loading={isResetting}
        className="vpm-touch-control"
        data-testid="home-reset-button"
        styles={{
          root: {
            minHeight: tokens.components['button-secondary'].height,
          },
        }}
      >
        {t('demo:homeReset.button')}
      </Button>

      <Modal opened={opened} onClose={close} title={t('demo:homeReset.title')} radius="lg" centered>
        <Stack gap="md">
          <Text size="sm" c={tokens.colors.muted}>
            {t('demo:homeReset.description')}
          </Text>
          <Group justify="flex-end" gap="sm">
            <Button
              variant="default"
              onClick={close}
              disabled={isResetting}
              className="vpm-touch-control"
            >
              {t('demo:homeReset.cancel')}
            </Button>
            <Button
              color="red"
              variant="outline"
              loading={isResetting}
              className="vpm-touch-control"
              onClick={() => {
                void handleConfirm();
              }}
              styles={{
                root: {
                  color: tokens.colors.danger,
                  borderColor: tokens.colors.danger,
                },
              }}
            >
              {t('demo:homeReset.confirm')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
