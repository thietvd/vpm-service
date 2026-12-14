import { Alert, Anchor, Button, Group, Text } from '@mantine/core';
import { IconArrowRight, IconCircleCheck, IconInfoCircle } from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import { ApiRequestError } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { DemoActionEvent } from '../../demo-bridge';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { MOCK_ACCOUNTS, type MockAccount } from '../db/accounts';
import { clearDemoAction, useDemoAction } from './events';
import { useDemoSession } from './useDemoSession';

interface ResolvedNextStep {
  completed: boolean;
  message: string;
  matchedAccount: MockAccount | null;
  targetPath: string | null;
}

function findCoordAccountForStation(stationId: number): MockAccount | null {
  return (
    MOCK_ACCOUNTS.find(
      (a) =>
        a.user.roles.includes('COORD') &&
        (a.user.all_stations || a.user.station_ids.includes(stationId)),
    ) ?? null
  );
}

function findEngineerAccount(engineerId: number): MockAccount | null {
  return MOCK_ACCOUNTS.find((a) => a.user.id === engineerId) ?? null;
}

function findBankSignerAccount(customerId: number, branchId: number | null): MockAccount | null {
  return (
    MOCK_ACCOUNTS.find(
      (a) =>
        a.user.roles.includes('CUSTOMER_SIGNER') &&
        a.user.customer_id === customerId &&
        (a.branch_ids.length === 0 || (branchId !== null && a.branch_ids.includes(branchId))),
    ) ?? null
  );
}

export default function NextStepNotice() {
  const event = useDemoAction();
  const { t } = useTranslation(['demo', 'common', 'errors']);
  const { me } = useSession();
  const { switchRole, isSwitching } = useDemoSession();

  if (!event || !me) {
    return null;
  }

  const resolve = (e: DemoActionEvent): ResolvedNextStep => {
    switch (e.kind) {
      case 'EMAIL_SIMULATED': {
        const matched = findCoordAccountForStation(1);
        return {
          completed: false,
          message: t('demo:nextStep.emailSimulated', { ticketNo: e.ticket_no }),
          matchedAccount: matched,
          targetPath: `/ticket/${e.ticket_id}`,
        };
      }
      case 'ASSIGNED': {
        const matched = findEngineerAccount(e.engineer_id);
        return {
          completed: false,
          message: t('demo:nextStep.assigned', {
            ticketNo: e.ticket_no,
            name: e.engineer_name,
          }),
          matchedAccount: matched,
          targetPath: `/viec-cua-toi/${e.ticket_id}`,
        };
      }
      case 'REJECTED': {
        const matched = findEngineerAccount(e.engineer_id);
        return {
          completed: false,
          message: t('demo:nextStep.rejected', {
            ticketNo: e.ticket_no,
            name: e.engineer_name,
          }),
          matchedAccount: matched,
          targetPath: `/viec-cua-toi/${e.ticket_id}`,
        };
      }
      case 'SUBMITTED': {
        const matched = findCoordAccountForStation(e.station_id);
        return {
          completed: false,
          message: matched
            ? t('demo:nextStep.submitted', { ticketNo: e.ticket_no })
            : t('demo:nextStep.submittedNoDemo', {
                ticketNo: e.ticket_no,
                stationId: e.station_id,
              }),
          matchedAccount: matched,
          targetPath: `/cho-duyet/${e.ticket_id}`,
        };
      }
      case 'REVIEW_COMMENT_SAVED': {
        const matched = findBankSignerAccount(e.customer_id, e.branch_id);
        return {
          completed: false,
          message: t('demo:nextStep.reviewSaved', {
            ticketNo: e.ticket_no,
            customerName: e.customer_name,
          }),
          matchedAccount: matched,
          targetPath: `/ky-xac-nhan/${e.ticket_id}`,
        };
      }
      case 'APPROVED':
      case 'SIGNED': {
        return {
          completed: true,
          message: t('demo:nextStep.completed', { ticketNo: e.ticket_no }),
          matchedAccount: null,
          targetPath: null,
        };
      }
    }
  };

  const step = resolve(event);
  const alertToken = step.completed
    ? tokens.components['alert-success']
    : tokens.components['alert-info'];

  const isCurrentUserTarget = step.matchedAccount !== null && me.id === step.matchedAccount.user.id;

  const handleSwitch = async () => {
    if (!step.matchedAccount || !step.targetPath) {
      return;
    }
    try {
      await switchRole(step.matchedAccount.user.username, step.targetPath);
    } catch (err: unknown) {
      const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
      notifications.show({
        color: 'red',
        message: t(`errors:${code}`, { defaultValue: t('errors:UNKNOWN') }),
      });
    }
  };

  return (
    <Alert
      role="status"
      data-testid="next-step-notice"
      withCloseButton
      closeButtonLabel={t('common:close')}
      onClose={clearDemoAction}
      icon={
        step.completed ? (
          <IconCircleCheck size={18} aria-hidden="true" />
        ) : (
          <IconInfoCircle size={18} aria-hidden="true" />
        )
      }
      classNames={{ closeButton: 'vpm-touch-control' }}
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
        <Text size="sm" fw={tokens.typography['label-md'].fontWeight} c={alertToken.textColor}>
          {step.message}
        </Text>

        {!step.completed && step.matchedAccount && step.targetPath ? (
          isCurrentUserTarget ? (
            <Anchor
              component={Link}
              to={step.targetPath}
              size="sm"
              fw={tokens.typography['label-md'].fontWeight}
              c={tokens.colors['primary-strong']}
              data-testid="next-step-open-link"
            >
              {t('demo:nextStep.openDetail', { ticketNo: event.ticket_no })}
            </Anchor>
          ) : (
            <Button
              size="xs"
              rightSection={<IconArrowRight size={14} aria-hidden="true" />}
              loading={isSwitching}
              className="vpm-touch-control"
              data-testid="next-step-switch-button"
              onClick={() => {
                void handleSwitch();
              }}
            >
              {t('demo:nextStep.switchTo', { name: step.matchedAccount.user.full_name })}
            </Button>
          )
        ) : null}
      </Group>
    </Alert>
  );
}
