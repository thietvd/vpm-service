import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  Radio,
  ScrollArea,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertCircle, IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { ApiRequestError, listTickets } from '@vpm/api-client';
import { OVERDUE_STATUSES } from '@vpm/ticket-rules';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { http } from '../../api/http';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { notifyDemoAction } from '../../demo-bridge';
import { useListCandidates } from '../../queries/org';
import { useAssignTicket } from '../../queries/tickets';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';

export interface AssignDialogTicket {
  id: number;
  ticket_no: string;
  station_id: number;
}

export interface AssignDialogProps {
  opened: boolean;
  onClose: () => void;
  ticket: AssignDialogTicket | null;
}

// TẠM: đếm số việc đang làm của KTV từ danh sách ticket; GĐ3 chốt endpoint riêng.
async function fetchEngineerActiveCounts(
  stationId: number,
  signal?: AbortSignal,
): Promise<Record<number, number>> {
  const counts: Record<number, number> = {};
  const pageSize = 200;
  let page = 1;
  let loaded = 0;
  let total = Infinity;

  while (loaded < total) {
    const res = await listTickets(
      http,
      {
        station_id: stationId,
        status: [...OVERDUE_STATUSES],
        page,
        page_size: pageSize,
      },
      signal,
    );
    total = res.total;
    for (const item of res.items) {
      if (item.engineer_id !== null) {
        counts[item.engineer_id] = (counts[item.engineer_id] ?? 0) + 1;
      }
    }
    loaded += res.items.length;
    if (res.items.length < pageSize) {
      break;
    }
    page += 1;
  }

  return counts;
}

export function AssignDialog({ opened, onClose, ticket }: AssignDialogProps) {
  const { t } = useTranslation(['coord', 'errors']);
  const { me } = useSession();
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [prevOpenTicketId, setPrevOpenTicketId] = useState<number | null>(null);

  const currentKey = opened && ticket ? ticket.id : null;
  if (currentKey !== prevOpenTicketId) {
    setPrevOpenTicketId(currentKey);
    setSearch('');
    setSelectedId(null);
    setValidationError(null);
  }

  const stationId = ticket?.station_id ?? 0;
  const candidatesQuery = useListCandidates({ station_id: stationId }, opened && stationId > 0);
  const countsQuery = useQuery<Record<number, number>>({
    queryKey: ['tickets', 'engineerActiveCounts', me?.id ?? null, stationId],
    queryFn: ({ signal }) => fetchEngineerActiveCounts(stationId, signal),
    enabled: opened && me !== null && stationId > 0,
  });

  const assignMutation = useAssignTicket();

  const engineers = useMemo(() => {
    const list = candidatesQuery.data ?? [];
    const onlyEngineers = list.filter(
      (c) => c.roles.includes('ENG') || c.roles.includes('TEAM_LEAD'),
    );
    const needle = search.trim().toLowerCase();
    if (!needle) {
      return onlyEngineers;
    }
    return onlyEngineers.filter(
      (c) =>
        c.full_name.toLowerCase().includes(needle) || c.username.toLowerCase().includes(needle),
    );
  }, [candidatesQuery.data, search]);

  const handleConfirm = async () => {
    if (!ticket) {
      return;
    }
    if (selectedId === null) {
      setValidationError(t('coord:assign.notSelected'));
      return;
    }
    setValidationError(null);
    try {
      const updated = await assignMutation.mutateAsync({
        id: ticket.id,
        input: { engineer_id: selectedId },
      });
      if (updated.engineer_id !== null && updated.engineer_name !== null) {
        notifyDemoAction({
          kind: 'ASSIGNED',
          ticket_id: updated.id,
          ticket_no: updated.ticket_no,
          engineer_id: updated.engineer_id,
          engineer_name: updated.engineer_name,
        });
      }
      notifications.show({
        color: 'green',
        message: t('coord:assign.success', {
          ticketNo: updated.ticket_no,
          engineer: updated.engineer_name ?? '',
        }),
      });
      onClose();
    } catch (err: unknown) {
      const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
      setValidationError(t(`errors:${code}`, { defaultValue: t('errors:UNKNOWN') }));
    }
  };

  const activeCounts = countsQuery.data ?? {};
  const dangerToken = tokens.components['alert-danger'];

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={t('coord:assign.title')}
      radius="lg"
      size="md"
      centered
    >
      <Stack gap="md">
        {ticket ? (
          <Text size="sm" c={tokens.colors.muted}>
            {t('coord:assign.subtitle', { ticketNo: ticket.ticket_no })}
          </Text>
        ) : null}

        <TextInput
          label={t('coord:assign.searchLabel')}
          placeholder={t('coord:assign.searchPlaceholder')}
          leftSection={<IconSearch size={16} aria-hidden="true" />}
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
        />

        {validationError ? (
          <Alert
            role="alert"
            icon={<IconAlertCircle size={16} aria-hidden="true" />}
            styles={{
              root: {
                backgroundColor: dangerToken.backgroundColor,
                color: dangerToken.textColor,
                borderRadius: dangerToken.rounded,
                padding: dangerToken.padding,
              },
              message: { color: dangerToken.textColor },
              icon: { color: dangerToken.textColor },
            }}
          >
            {validationError}
          </Alert>
        ) : null}

        {candidatesQuery.isLoading ? (
          <LoadingState rows={4} />
        ) : candidatesQuery.isError ? (
          <ErrorState
            error={candidatesQuery.error}
            onRetry={() => {
              void candidatesQuery.refetch();
            }}
          />
        ) : engineers.length === 0 ? (
          <EmptyState message={t('coord:assign.emptyCandidates')} />
        ) : (
          <ScrollArea.Autosize mah={300}>
            <Stack gap="xs">
              {engineers.map((eng) => {
                const isSelected = selectedId === eng.id;
                const jobCount = activeCounts[eng.id] ?? 0;
                return (
                  <UnstyledButton
                    key={eng.id}
                    data-engineer-username={eng.username}
                    data-engineer-id={eng.id}
                    onClick={() => {
                      setSelectedId(eng.id);
                      setValidationError(null);
                    }}
                    style={{
                      display: 'block',
                      width: '100%',
                      padding: tokens.spacing.md,
                      borderRadius: tokens.rounded.md,
                      backgroundColor: isSelected
                        ? tokens.colors['primary-soft']
                        : tokens.colors.surface,
                      border: `${tokens.components.divider.height} solid ${
                        isSelected ? tokens.colors.primary : tokens.colors.border
                      }`,
                    }}
                  >
                    <Group justify="space-between" align="center" wrap="nowrap" gap="sm">
                      <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
                        <Radio
                          checked={isSelected}
                          onChange={() => {
                            setSelectedId(eng.id);
                            setValidationError(null);
                          }}
                          tabIndex={-1}
                          aria-hidden="true"
                        />
                        <Stack gap={0} style={{ minWidth: 0 }}>
                          <Text
                            size="sm"
                            fw={tokens.typography['label-md'].fontWeight}
                            c={tokens.colors.text}
                            truncate="end"
                          >
                            {eng.full_name}
                          </Text>
                          <Text
                            size="xs"
                            c={tokens.colors.muted}
                            style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}
                          >
                            {eng.username}
                          </Text>
                        </Stack>
                      </Group>

                      <Badge
                        variant="light"
                        radius="xl"
                        styles={{
                          root: {
                            backgroundColor:
                              jobCount > 0 ? tokens.colors['info-soft'] : tokens.colors.background,
                            color: jobCount > 0 ? tokens.colors.info : tokens.colors.muted,
                            textTransform: 'none',
                            flexShrink: 0,
                          },
                        }}
                      >
                        {t('coord:assign.activeJobs', { count: jobCount })}
                      </Badge>
                    </Group>
                  </UnstyledButton>
                );
              })}
            </Stack>
          </ScrollArea.Autosize>
        )}

        <Group justify="flex-end" gap="sm">
          <Button
            variant="default"
            onClick={onClose}
            disabled={assignMutation.isPending}
            className="vpm-touch-control"
          >
            {t('coord:assign.cancel')}
          </Button>
          <Button
            loading={assignMutation.isPending}
            className="vpm-touch-control"
            onClick={() => {
              void handleConfirm();
            }}
          >
            {t('coord:assign.confirm')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
