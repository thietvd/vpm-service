import { Anchor, Button, Group, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconMailPlus } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import { simulateEmail, type SimulateEmailResponse } from '@vpm/api-client/demo';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { http } from '../../api/http';
import { tokens } from '../../theme/tokens.gen';
import { publish } from './events';

export default function EmailSimulate() {
  const { t } = useTranslation(['demo', 'errors']);
  const qc = useQueryClient();
  const [lastCreated, setLastCreated] = useState<SimulateEmailResponse | null>(null);

  const mutation = useMutation<SimulateEmailResponse, Error, void>({
    mutationFn: () => simulateEmail(http),
    onSuccess: async (res) => {
      setLastCreated(res);
      publish({
        kind: 'EMAIL_SIMULATED',
        ticket_id: res.ticket_id,
        ticket_no: res.ticket_no,
      });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['emails'] }),
        qc.invalidateQueries({ queryKey: ['tickets'] }),
        qc.invalidateQueries({ queryKey: ['dashboard'] }),
        qc.invalidateQueries({ queryKey: ['reports'] }),
      ]);
    },
    onError: (err) => {
      const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
      notifications.show({
        color: 'red',
        message: t(`errors:${code}`, { defaultValue: t('errors:UNKNOWN') }),
      });
    },
  });

  return (
    <Group gap="sm" wrap="wrap" align="center">
      {lastCreated ? (
        <Group gap="xs" wrap="nowrap">
          <Text size="sm" c={tokens.colors.success}>
            {t('demo:emailSimulate.created', { ticketNo: lastCreated.ticket_no })}
          </Text>
          <Anchor
            component={Link}
            to={`/ticket/${lastCreated.ticket_id}`}
            size="sm"
            fw={tokens.typography['label-md'].fontWeight}
            data-testid="email-simulate-ticket-link"
          >
            {t('demo:emailSimulate.openTicket', { ticketNo: lastCreated.ticket_no })}
          </Anchor>
        </Group>
      ) : null}

      <Button
        leftSection={<IconMailPlus size={16} aria-hidden="true" />}
        loading={mutation.isPending}
        className="vpm-touch-control"
        data-testid="email-simulate-button"
        onClick={() => {
          mutation.mutate();
        }}
        styles={{
          root: {
            minHeight: tokens.components['button-primary'].height,
          },
        }}
      >
        {t('demo:emailSimulate.button')}
      </Button>
    </Group>
  );
}
