import {
  Alert,
  Badge,
  Box,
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
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiRequestError, getTicket, listTickets } from '@vpm/api-client';
import { OVERDUE_STATUSES } from '@vpm/ticket-rules';
import { useEffect, useMemo, useRef, useState } from 'react';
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
import { getTicketCoordinatorActions } from './actions';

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

interface TicketLockState {
  reason: 'stale' | 'forbidden' | 'reloading';
  lockedAt: number;
  errorMessage: string;
  hint: string;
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
  const qc = useQueryClient();

  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localHint, setLocalHint] = useState<string | null>(null);
  const [ticketLocks, setTicketLocks] = useState<Record<string, TicketLockState>>({});
  const [isSubmittingState, setIsSubmittingState] = useState(false);
  const [prevOpenTicketId, setPrevOpenTicketId] = useState<number | null>(null);

  const submittingRef = useRef(false);
  const activeTicketIdRef = useRef<number | null>(null);

  const currentKey = opened && ticket ? ticket.id : null;
  if (currentKey !== prevOpenTicketId) {
    setPrevOpenTicketId(currentKey);
    setSearch('');
    setSelectedId(null);
    setLocalError(null);
    setLocalHint(null);
    setIsSubmittingState(false);
  }

  useEffect(() => {
    activeTicketIdRef.current = currentKey;
    if (currentKey === null) {
      submittingRef.current = false;
    }
  }, [currentKey]);

  const sessionKey = me
    ? `${me.id}:${me.roles.join(',')}:${me.stations.all ? 'ALL' : me.stations.ids.join(',')}`
    : 'anon';
  const lockKey = ticket ? `${sessionKey}:${ticket.id}` : null;
  const rawLock = lockKey ? (ticketLocks[lockKey] ?? null) : null;

  const stationId = ticket?.station_id ?? 0;
  const candidatesQuery = useListCandidates({ station_id: stationId }, opened && stationId > 0);
  const countsQuery = useQuery<Record<number, number>>({
    queryKey: ['tickets', 'engineerActiveCounts', me?.id ?? null, stationId],
    queryFn: ({ signal }) => fetchEngineerActiveCounts(stationId, signal),
    enabled: opened && me !== null && stationId > 0,
  });

  const verifyTicketQuery = useQuery({
    queryKey: ['tickets', 'getTicket', me?.id ?? null, ticket?.id ?? null],
    queryFn: ({ signal }) => getTicket(http, ticket!.id, signal),
    enabled: me !== null && ticket !== null && rawLock?.reason === 'stale',
    retry: false,
    staleTime: 0,
  });

  const isStaleVerifiedAssignable =
    rawLock?.reason === 'stale' &&
    verifyTicketQuery.isSuccess &&
    !verifyTicketQuery.isFetching &&
    verifyTicketQuery.dataUpdatedAt > rawLock.lockedAt &&
    me !== null &&
    getTicketCoordinatorActions(verifyTicketQuery.data, me).canAssign;

  const activeLock = isStaleVerifiedAssignable ? null : rawLock;

  const assignMutation = useAssignTicket();
  const isSubmitting = isSubmittingState || assignMutation.isPending;
  const isActionLocked = activeLock !== null;
  const isCandidatesBusy =
    activeLock?.reason === 'reloading' || candidatesQuery.isFetching || candidatesQuery.isError;
  const isInteractionBlocked = isSubmitting || isActionLocked || isCandidatesBusy;

  const displayedError = localError ?? activeLock?.errorMessage ?? null;
  const displayedHint = localHint ?? activeLock?.hint ?? null;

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

  const handleModalClose = () => {
    if (submittingRef.current || assignMutation.isPending) {
      return;
    }
    onClose();
  };

  const handleSelectCandidate = (engineerId: number) => {
    if (submittingRef.current || assignMutation.isPending || isInteractionBlocked) {
      return;
    }
    setSelectedId(engineerId);
    setLocalError(null);
    setLocalHint(null);
  };

  const handleConfirm = async () => {
    if (
      !ticket ||
      !lockKey ||
      submittingRef.current ||
      assignMutation.isPending ||
      isInteractionBlocked
    ) {
      return;
    }
    if (selectedId === null) {
      setLocalError(t('coord:assign.notSelected'));
      return;
    }

    const submittingTicketId = ticket.id;
    const submittingLockKey = lockKey;
    submittingRef.current = true;
    setIsSubmittingState(true);
    setLocalError(null);
    setLocalHint(null);

    try {
      const updated = await assignMutation.mutateAsync({
        id: submittingTicketId,
        input: { engineer_id: selectedId },
      });
      void qc.invalidateQueries({ queryKey: ['tickets', 'engineerActiveCounts'] });

      setTicketLocks((prev) => {
        if (!(submittingLockKey in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[submittingLockKey];
        return next;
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
      if (activeTicketIdRef.current === submittingTicketId) {
        submittingRef.current = false;
        setIsSubmittingState(false);
        onClose();
      }
    } catch (err: unknown) {
      if (activeTicketIdRef.current !== submittingTicketId) {
        return;
      }
      const status = err instanceof ApiRequestError ? err.status : null;
      const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
      const errorMessage = t(`errors:${code}`, { defaultValue: t('errors:UNKNOWN') });
      setLocalError(errorMessage);

      if (status === 409 || status === 404) {
        const hint = t('coord:assign.staleTicketNotice');
        setLocalHint(hint);
        setTicketLocks((prev) => ({
          ...prev,
          [submittingLockKey]: {
            reason: 'stale',
            lockedAt: Date.now(),
            errorMessage,
            hint,
          },
        }));
        void Promise.all([
          qc.invalidateQueries({ queryKey: ['tickets', 'getTicket'] }),
          qc.invalidateQueries({ queryKey: ['tickets', 'listTickets'] }),
          qc.invalidateQueries({ queryKey: ['dashboard'] }),
          qc.invalidateQueries({ queryKey: ['tickets', 'engineerActiveCounts'] }),
        ]);
      } else if (status === 422) {
        const hint = t('coord:assign.reselectAssignee');
        const reloadStamp = Date.now();
        setSelectedId(null);
        setLocalHint(hint);
        setTicketLocks((prev) => ({
          ...prev,
          [submittingLockKey]: {
            reason: 'reloading',
            lockedAt: reloadStamp,
            errorMessage,
            hint,
          },
        }));
        void Promise.all([candidatesQuery.refetch(), countsQuery.refetch()]).then(
          ([candResult]) => {
            if (candResult.status === 'success') {
              setTicketLocks((prev) => {
                const current = prev[submittingLockKey];
                if (
                  !current ||
                  current.reason !== 'reloading' ||
                  current.lockedAt !== reloadStamp
                ) {
                  return prev;
                }
                const next = { ...prev };
                delete next[submittingLockKey];
                return next;
              });
            }
          },
        );
      } else if (status === 403) {
        const hint = t('coord:assign.forbiddenNotice');
        setLocalHint(hint);
        setTicketLocks((prev) => ({
          ...prev,
          [submittingLockKey]: {
            reason: 'forbidden',
            lockedAt: Date.now(),
            errorMessage,
            hint,
          },
        }));
      }
    } finally {
      submittingRef.current = false;
      setIsSubmittingState(false);
    }
  };

  const dangerToken = tokens.components['alert-danger'];
  const warningToken = tokens.components['alert-warning'];

  return (
    <Modal
      opened={opened}
      onClose={handleModalClose}
      closeOnEscape={!isSubmitting}
      closeOnClickOutside={!isSubmitting}
      withCloseButton={!isSubmitting}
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
          disabled={isInteractionBlocked}
          onChange={(e) => setSearch(e.currentTarget.value)}
        />

        {displayedError ? (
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
            <Stack gap="xs">
              <Text size="sm" c={dangerToken.textColor}>
                {displayedError}
              </Text>
              {displayedHint ? (
                <Text size="xs" c={dangerToken.textColor}>
                  {displayedHint}
                </Text>
              ) : null}
            </Stack>
          </Alert>
        ) : null}

        {countsQuery.isError ? (
          <Alert
            role="alert"
            icon={<IconAlertCircle size={16} aria-hidden="true" />}
            styles={{
              root: {
                backgroundColor: warningToken.backgroundColor,
                color: warningToken.textColor,
                borderRadius: warningToken.rounded,
                padding: warningToken.padding,
              },
              message: { color: warningToken.textColor },
              icon: { color: warningToken.textColor },
            }}
          >
            <Group justify="space-between" align="center" wrap="wrap" gap="xs">
              <Text size="xs" c={warningToken.textColor}>
                {t('coord:assign.countsError')}
              </Text>
              <Button
                size="xs"
                variant="default"
                disabled={countsQuery.isFetching || isSubmitting}
                onClick={() => {
                  void countsQuery.refetch();
                }}
              >
                {t('coord:assign.retryCounts')}
              </Button>
            </Group>
          </Alert>
        ) : null}

        {candidatesQuery.isLoading ? (
          <LoadingState rows={4} />
        ) : candidatesQuery.isError ? (
          <ErrorState
            error={candidatesQuery.error}
            onRetry={() => {
              void candidatesQuery.refetch().then((res) => {
                if (res.status === 'success' && lockKey) {
                  setTicketLocks((prev) => {
                    if (prev[lockKey]?.reason !== 'reloading') {
                      return prev;
                    }
                    const next = { ...prev };
                    delete next[lockKey];
                    return next;
                  });
                }
              });
            }}
          />
        ) : engineers.length === 0 ? (
          <EmptyState message={t('coord:assign.emptyCandidates')} />
        ) : (
          <Box
            style={{
              border: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
              borderRadius: tokens.rounded.md,
              backgroundColor: tokens.colors.background,
              padding: tokens.spacing.xs,
            }}
          >
            <ScrollArea.Autosize mah={380} type="auto">
              <Stack gap="xs">
                {engineers.map((eng) => {
                  const isSelected = selectedId === eng.id;
                  const hasCounts = countsQuery.isSuccess;
                  const jobCount = hasCounts ? (countsQuery.data[eng.id] ?? 0) : null;
                  const badgeLabel = hasCounts
                    ? t('coord:assign.activeJobs', { count: jobCount ?? 0 })
                    : countsQuery.isError
                      ? t('coord:assign.countsUnknown')
                      : t('coord:assign.countsLoading');
                  const isBusy = jobCount !== null && jobCount > 0;

                  return (
                    <UnstyledButton
                      key={eng.id}
                      data-engineer-username={eng.username}
                      data-engineer-id={eng.id}
                      disabled={isInteractionBlocked}
                      onClick={() => handleSelectCandidate(eng.id)}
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
                        opacity: isInteractionBlocked ? 0.7 : 1,
                      }}
                    >
                      <Group justify="space-between" align="center" wrap="nowrap" gap="sm">
                        <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
                          <Radio
                            checked={isSelected}
                            disabled={isInteractionBlocked}
                            onChange={() => handleSelectCandidate(eng.id)}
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
                              backgroundColor: isBusy
                                ? tokens.colors['info-soft']
                                : tokens.colors.background,
                              color: isBusy ? tokens.colors.info : tokens.colors.muted,
                              textTransform: 'none',
                              flexShrink: 0,
                            },
                          }}
                        >
                          {badgeLabel}
                        </Badge>
                      </Group>
                    </UnstyledButton>
                  );
                })}
              </Stack>
            </ScrollArea.Autosize>
          </Box>
        )}

        <Group justify="flex-end" gap="sm">
          <Button
            variant="default"
            onClick={handleModalClose}
            disabled={isSubmitting}
            className="vpm-touch-control"
          >
            {t('coord:assign.cancel')}
          </Button>
          <Button
            loading={isSubmitting}
            disabled={isInteractionBlocked}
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
