import { Button, Card, Group, Stack, Text, Title } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { IconArrowLeft, IconUserPlus, IconUsers } from '@tabler/icons-react';
import type { TicketStatus } from '@vpm/shared';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { TicketHistory } from '../../components/TicketHistory';
import { TicketLogs } from '../../components/TicketLogs';
import { useGetTicket } from '../../queries/tickets';
import { tokens } from '../../theme/tokens.gen';
import { AssignDialog } from './AssignDialog';
import { Attachments } from './detail/Attachments';
import { BasicInfo } from './detail/BasicInfo';
import { Header } from './detail/Header';
import { Parts } from './detail/Parts';
import { Pauses } from './detail/Pauses';
import { Processing } from './detail/Processing';
import { Review } from './detail/Review';
import { SlaResult } from './detail/SlaResult';

const REDISPATCH_STATUSES: ReadonlySet<TicketStatus> = new Set([
  'ASSIGN',
  'RECEIVING',
  'STARTOFF',
  'ARRIVED',
  'SOLVING',
  'SOLVED',
  'REJECTED',
]);

function DetailSection({
  title,
  testId,
  children,
}: {
  title: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <Card
      data-testid={testId}
      style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
    >
      <Stack gap="md">
        <Title order={3}>{title}</Title>
        {children}
      </Stack>
    </Card>
  );
}

export function TicketDetailPage() {
  const { t } = useTranslation(['coord', 'common']);
  const { id } = useParams();
  const navigate = useNavigate();
  const [assignOpened, { open: openAssign, close: closeAssign }] = useDisclosure(false);

  const parsedId = id && /^\d+$/.test(id) ? Number(id) : null;
  const ticketId = parsedId !== null && parsedId > 0 ? parsedId : null;

  const { data: ticket, isLoading, isError, error, refetch } = useGetTicket(ticketId);

  const showOfficialOnly = () => {
    notifications.show({
      color: 'blue',
      message: t('coord:tickets.actions.officialOnly'),
    });
  };

  const handleBack = () => {
    if (window.history.length > 1) {
      void navigate(-1);
    } else {
      void navigate('/ticket');
    }
  };

  if (ticketId === null) {
    return (
      <Stack gap="md">
        <Group>
          <Button
            variant="default"
            leftSection={<IconArrowLeft size={16} aria-hidden="true" />}
            className="vpm-touch-control"
            onClick={handleBack}
          >
            {t('coord:tickets.actions.back')}
          </Button>
        </Group>
        <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
          <Text size="sm" c={tokens.colors.danger}>
            {t('coord:detail.invalidId')}
          </Text>
        </Card>
      </Stack>
    );
  }

  if (isLoading) {
    return <LoadingState rows={8} />;
  }

  if (isError || !ticket) {
    return (
      <Stack gap="md">
        <Group>
          <Button
            variant="default"
            leftSection={<IconArrowLeft size={16} aria-hidden="true" />}
            className="vpm-touch-control"
            onClick={handleBack}
          >
            {t('coord:tickets.actions.back')}
          </Button>
        </Group>
        <ErrorState error={error} onRetry={() => void refetch()} />
      </Stack>
    );
  }

  const canAssignNew = ticket.status === 'NEW';
  const canReassignRejected = ticket.status === 'REJECTED';
  const canRedispatch = REDISPATCH_STATUSES.has(ticket.status);

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="center" wrap="wrap" gap="sm">
        <Button
          variant="default"
          leftSection={<IconArrowLeft size={16} aria-hidden="true" />}
          className="vpm-touch-control"
          onClick={handleBack}
        >
          {t('coord:tickets.actions.back')}
        </Button>

        <Group gap="sm" wrap="wrap">
          {canAssignNew ? (
            <Button
              leftSection={<IconUserPlus size={16} aria-hidden="true" />}
              className="vpm-touch-control"
              onClick={openAssign}
            >
              {t('coord:tickets.actions.assign')}
            </Button>
          ) : null}

          {canReassignRejected ? (
            <Button
              variant="outline"
              leftSection={<IconUserPlus size={16} aria-hidden="true" />}
              className="vpm-touch-control"
              onClick={showOfficialOnly}
            >
              {t('coord:tickets.actions.reassign')}
            </Button>
          ) : null}

          {canRedispatch ? (
            <Button
              variant="default"
              leftSection={<IconUsers size={16} aria-hidden="true" />}
              className="vpm-touch-control"
              onClick={showOfficialOnly}
            >
              {t('coord:tickets.actions.redispatch')}
            </Button>
          ) : null}
        </Group>
      </Group>

      <DetailSection title={t('coord:detail.blocks.header')} testId="detail-block-1">
        <Header ticket={ticket} />
      </DetailSection>

      <DetailSection title={t('coord:detail.blocks.basicInfo')} testId="detail-block-2">
        <BasicInfo ticket={ticket} />
      </DetailSection>

      <DetailSection title={t('coord:detail.blocks.processing')} testId="detail-block-3">
        <Processing ticket={ticket} />
      </DetailSection>

      <DetailSection title={t('coord:detail.blocks.pauses')} testId="detail-block-4">
        <Pauses ticket={ticket} />
      </DetailSection>

      <DetailSection title={t('coord:detail.blocks.parts')} testId="detail-block-5">
        <Parts ticket={ticket} />
      </DetailSection>

      <DetailSection title={t('coord:detail.blocks.attachments')} testId="detail-block-6">
        <Attachments ticket={ticket} />
      </DetailSection>

      <DetailSection title={t('coord:detail.blocks.review')} testId="detail-block-7">
        <Review ticket={ticket} />
      </DetailSection>

      <DetailSection title={t('coord:detail.blocks.history')} testId="detail-block-8">
        <TicketHistory history={ticket.history} />
      </DetailSection>

      <DetailSection title={t('coord:detail.blocks.logs')} testId="detail-block-9">
        <TicketLogs
          steps={ticket.steps}
          log={ticket.log}
          appointments={ticket.appointments}
          notes={ticket.notes}
        />
      </DetailSection>

      <DetailSection title={t('coord:detail.blocks.sla')} testId="detail-block-10">
        <SlaResult ticket={ticket} />
      </DetailSection>

      <AssignDialog
        opened={assignOpened}
        onClose={closeAssign}
        ticket={{
          id: ticket.id,
          ticket_no: ticket.ticket_no,
          station_id: ticket.station_id,
        }}
      />
    </Stack>
  );
}
