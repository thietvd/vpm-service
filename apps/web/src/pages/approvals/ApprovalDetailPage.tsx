import {
  Alert,
  Button,
  Card,
  Group,
  Modal,
  Select,
  Stack,
  Text,
  Textarea,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
  IconArrowBackUp,
  IconArrowLeft,
  IconCheck,
  IconInfoCircle,
  IconMessageCheck,
} from '@tabler/icons-react';
import { ApiRequestError } from '@vpm/api-client';
import {
  allowedTransitions,
  missingProcessFields,
  type RuleActor,
  type RuleTicket,
} from '@vpm/ticket-rules';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { TicketHistory } from '../../components/TicketHistory';
import { TicketLogs } from '../../components/TicketLogs';
import { notifyDemoAction } from '../../demo-bridge';
import { useApproveTicket, useRejectTicket, useSaveReviewComment } from '../../queries/approvals';
import { useGetTicket } from '../../queries/tickets';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { Attachments } from '../tickets/detail/Attachments';
import { BasicInfo } from '../tickets/detail/BasicInfo';
import { Header } from '../tickets/detail/Header';
import { Parts } from '../tickets/detail/Parts';
import { Pauses } from '../tickets/detail/Pauses';
import { Processing } from '../tickets/detail/Processing';
import { Review } from '../tickets/detail/Review';
import { SlaResult } from '../tickets/detail/SlaResult';

interface ValidationIssue {
  path?: Array<string | number>;
  code?: string;
}

function extractFieldErrors(error: unknown, fallbackMsg: string): Record<string, string> {
  if (!(error instanceof ApiRequestError) || error.code !== 'VALIDATION_FAILED') {
    return {};
  }
  const issues = error.details?.['issues'];
  if (!Array.isArray(issues)) {
    return {};
  }
  const map: Record<string, string> = {};
  for (const raw of issues as ValidationIssue[]) {
    const field = raw.path?.[0];
    if (typeof field === 'string' && !(field in map)) {
      map[field] = fallbackMsg;
    }
  }
  return map;
}

function isTemporaryReloadError(error: Error): boolean {
  if (error instanceof ApiRequestError) {
    return error.status === 408 || (error.status >= 500 && error.status < 600);
  }
  return error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError';
}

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

export function ApprovalDetailPage() {
  const { t } = useTranslation(['approval', 'coord', 'ticket', 'errors', 'common']);
  const { me, roles } = useSession();
  const { id } = useParams();

  const parsedId = id && /^\d+$/.test(id) ? Number(id) : null;
  const ticketId = parsedId !== null && parsedId > 0 ? parsedId : null;

  const { data: ticket, isPending, isError, error, refetch } = useGetTicket(ticketId);
  const approveMutation = useApproveTicket();
  const rejectMutation = useRejectTicket();
  const saveReviewMutation = useSaveReviewComment();

  const [visibleTicketId, setVisibleTicketId] = useState<number | null>(null);
  const [syncedReviewTicketId, setSyncedReviewTicketId] = useState<number | null>(null);
  const [internalReview, setInternalReview] = useState('');
  const [reviewFieldError, setReviewFieldError] = useState<string | null>(null);
  const [reviewBannerError, setReviewBannerError] = useState<string | null>(null);

  // Approve modal state
  const [approveOpened, setApproveOpened] = useState(false);
  const [satisfaction, setSatisfaction] = useState<string | null>(null);
  const [customerComment, setCustomerComment] = useState('');
  const [approveReviewComment, setApproveReviewComment] = useState('');
  const [approveFieldErrors, setApproveFieldErrors] = useState<Record<string, string>>({});
  const [approveBannerError, setApproveBannerError] = useState<string | null>(null);

  // Reject modal state
  const [rejectOpened, setRejectOpened] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectFieldError, setRejectFieldError] = useState<string | null>(null);
  const [rejectBannerError, setRejectBannerError] = useState<string | null>(null);

  const satisfactionOptions = useMemo(
    () =>
      (['1', '2', '3', '4', '5'] as const).map((value) => ({
        value,
        label: t(`coord:satisfactionLabels.${value}`),
      })),
    [t],
  );

  if (ticketId === null) {
    return (
      <Stack gap="md">
        <Group>
          <Button
            component={Link}
            to="/cho-duyet"
            variant="default"
            leftSection={<IconArrowLeft size={16} aria-hidden="true" />}
            className="vpm-touch-control"
          >
            {t('approval:detail.backToList')}
          </Button>
        </Group>
        <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
          <Text size="sm" c={tokens.colors.danger}>
            {t('approval:detail.invalidId')}
          </Text>
        </Card>
      </Stack>
    );
  }

  if (isPending) {
    return <LoadingState rows={8} />;
  }

  const keepForm = isError && visibleTicketId === ticketId && isTemporaryReloadError(error);
  const nextVisibleId = ticket && (!isError || keepForm) ? ticketId : null;
  if (nextVisibleId !== visibleTicketId) {
    setVisibleTicketId(nextVisibleId);
  }

  if (!ticket || nextVisibleId === null) {
    return (
      <Stack gap="md">
        <Group>
          <Button
            component={Link}
            to="/cho-duyet"
            variant="default"
            leftSection={<IconArrowLeft size={16} aria-hidden="true" />}
            className="vpm-touch-control"
          >
            {t('approval:detail.backToList')}
          </Button>
        </Group>
        <ErrorState
          error={error}
          onRetry={() => {
            void refetch();
          }}
        />
      </Stack>
    );
  }

  // Sync initial internal review comment once when opening a ticket
  if (syncedReviewTicketId !== ticket.id) {
    setSyncedReviewTicketId(ticket.id);
    setInternalReview(ticket.review_comment ?? '');
    setReviewFieldError(null);
    setReviewBannerError(null);
  }

  const ruleTicket: RuleTicket = {
    status: ticket.status,
    signature_stage: ticket.signature_stage,
    engineer_id: ticket.engineer_id,
    station_id: ticket.station_id,
    customer_id: ticket.customer_id,
    branch_id: ticket.branch_id,
    submission_no: ticket.submission_no,
    signs: ticket.signs,
    tms_closed_at: ticket.tms_closed_at,
    missing_fields: missingProcessFields(ticket),
  };

  const ruleActor: RuleActor = {
    user_id: me?.id ?? -1,
    roles,
    station_ids: me ? (me.stations.all ? 'ALL' : me.stations.ids) : [],
    led_team_engineer_ids: [],
    customer_id: null,
    branch_ids: [],
  };

  const transitions = allowedTransitions(ruleTicket, ruleActor);
  const canApprove = transitions.includes('SUCCESS');
  const canReject = transitions.includes('REJECTED');
  const showInternalReview = canReject && !canApprove;
  const anySaving =
    approveMutation.isPending || rejectMutation.isPending || saveReviewMutation.isPending;

  const translateApiError = (err: unknown): string => {
    const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
    return t(`errors:${code}`, { defaultValue: t('errors:UNKNOWN') });
  };

  const handleSaveReview = async () => {
    setReviewFieldError(null);
    setReviewBannerError(null);
    const trimmed = internalReview.trim();
    try {
      const updated = await saveReviewMutation.mutateAsync({
        id: ticket.id,
        input: { review_comment: trimmed.length > 0 ? trimmed : null },
      });
      setInternalReview(updated.review_comment ?? '');
      notifications.show({
        color: 'green',
        message: t('approval:detail.reviewSavedSuccess', { ticketNo: updated.ticket_no }),
      });
      notifyDemoAction({
        kind: 'REVIEW_COMMENT_SAVED',
        ticket_id: updated.id,
        ticket_no: updated.ticket_no,
        customer_id: updated.customer_id,
        customer_name: updated.customer_name,
        branch_id: updated.branch_id,
      });
    } catch (err: unknown) {
      const fields = extractFieldErrors(err, t('approval:detail.fieldInvalid'));
      if (fields['review_comment']) {
        setReviewFieldError(fields['review_comment']);
      } else {
        setReviewBannerError(translateApiError(err));
      }
    }
  };

  const openApproveModal = () => {
    setSatisfaction(ticket.satisfaction !== null ? String(ticket.satisfaction) : null);
    setCustomerComment(ticket.customer_review_comment ?? '');
    setApproveReviewComment(ticket.review_comment ?? '');
    setApproveFieldErrors({});
    setApproveBannerError(null);
    setApproveOpened(true);
  };

  const handleApprove = async () => {
    setApproveFieldErrors({});
    setApproveBannerError(null);
    if (!satisfaction) {
      setApproveFieldErrors({
        satisfaction: t('approval:detail.approveModal.satisfactionRequired'),
      });
      return;
    }
    const satNum = Number(satisfaction);
    const custTrim = customerComment.trim();
    const revTrim = approveReviewComment.trim();

    try {
      const updated = await approveMutation.mutateAsync({
        id: ticket.id,
        input: {
          satisfaction: satNum,
          customer_review_comment: custTrim.length > 0 ? custTrim : null,
          review_comment: revTrim.length > 0 ? revTrim : null,
        },
      });
      setApproveOpened(false);
      notifications.show({
        color: 'green',
        message: t('approval:detail.approveModal.success', { ticketNo: updated.ticket_no }),
      });
      notifyDemoAction({
        kind: 'APPROVED',
        ticket_id: updated.id,
        ticket_no: updated.ticket_no,
      });
    } catch (err: unknown) {
      const fields = extractFieldErrors(err, t('approval:detail.fieldInvalid'));
      if (Object.keys(fields).length > 0) {
        setApproveFieldErrors(fields);
      } else {
        setApproveBannerError(translateApiError(err));
      }
    }
  };

  const openRejectModal = () => {
    setRejectReason('');
    setRejectFieldError(null);
    setRejectBannerError(null);
    setRejectOpened(true);
  };

  const handleReject = async () => {
    setRejectFieldError(null);
    setRejectBannerError(null);
    const trimmed = rejectReason.trim();
    try {
      const updated = await rejectMutation.mutateAsync({
        id: ticket.id,
        input: { comment: trimmed.length > 0 ? trimmed : null },
      });
      setRejectOpened(false);
      notifications.show({
        color: 'orange',
        message: t('approval:detail.rejectModal.success', { ticketNo: updated.ticket_no }),
      });
      if (updated.engineer_id !== null && updated.engineer_name !== null) {
        notifyDemoAction({
          kind: 'REJECTED',
          ticket_id: updated.id,
          ticket_no: updated.ticket_no,
          engineer_id: updated.engineer_id,
          engineer_name: updated.engineer_name,
        });
      }
    } catch (err: unknown) {
      const fields = extractFieldErrors(err, t('approval:detail.fieldInvalid'));
      if (fields['comment']) {
        setRejectFieldError(fields['comment']);
      } else {
        setRejectBannerError(translateApiError(err));
      }
    }
  };

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="center" wrap="wrap" gap="sm">
        <Button
          component={Link}
          to="/cho-duyet"
          variant="default"
          leftSection={<IconArrowLeft size={16} aria-hidden="true" />}
          className="vpm-touch-control"
        >
          {t('approval:detail.backToList')}
        </Button>

        <Group gap="sm" wrap="wrap">
          {canReject ? (
            <Button
              variant="outline"
              color="red"
              leftSection={<IconArrowBackUp size={16} aria-hidden="true" />}
              className="vpm-touch-control"
              data-testid="approval-reject-btn"
              disabled={anySaving}
              onClick={openRejectModal}
            >
              {t('approval:detail.rejectButton')}
            </Button>
          ) : null}

          {canApprove ? (
            <Button
              leftSection={<IconCheck size={16} aria-hidden="true" />}
              className="vpm-touch-control"
              data-testid="approval-approve-btn"
              disabled={anySaving}
              onClick={openApproveModal}
            >
              {t('approval:detail.approveButton')}
            </Button>
          ) : null}
        </Group>
      </Group>

      {keepForm ? (
        <ErrorState
          error={error}
          onRetry={() => {
            void refetch();
          }}
        />
      ) : null}

      {showInternalReview ? (
        <Card
          data-testid="approval-internal-review-card"
          style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
        >
          <Stack gap="md">
            <Alert
              role="status"
              radius="md"
              icon={<IconInfoCircle size={18} aria-hidden="true" />}
              styles={{
                root: {
                  backgroundColor: tokens.components['alert-info'].backgroundColor,
                  color: tokens.components['alert-info'].textColor,
                  padding: tokens.components['alert-info'].padding,
                },
                message: {
                  color: tokens.components['alert-info'].textColor,
                },
                icon: {
                  color: tokens.components['alert-info'].textColor,
                },
              }}
            >
              {t('approval:detail.waitingBankNotice')}
            </Alert>

            {reviewBannerError ? (
              <Alert
                role="alert"
                radius="md"
                styles={{
                  root: {
                    backgroundColor: tokens.components['alert-danger'].backgroundColor,
                    color: tokens.components['alert-danger'].textColor,
                    padding: tokens.components['alert-danger'].padding,
                  },
                  message: {
                    color: tokens.components['alert-danger'].textColor,
                  },
                }}
              >
                {reviewBannerError}
              </Alert>
            ) : null}

            <Textarea
              label={t('approval:detail.internalReviewLabel')}
              placeholder={t('approval:detail.internalReviewPlaceholder')}
              minRows={3}
              autosize
              value={internalReview}
              error={reviewFieldError}
              disabled={anySaving}
              onChange={(event) => {
                setInternalReview(event.currentTarget.value);
                setReviewFieldError(null);
              }}
            />

            <Group justify="flex-end">
              <Button
                leftSection={<IconMessageCheck size={16} aria-hidden="true" />}
                className="vpm-touch-control"
                data-testid="approval-save-review-btn"
                loading={saveReviewMutation.isPending}
                disabled={anySaving}
                onClick={() => {
                  void handleSaveReview();
                }}
              >
                {t('approval:detail.saveReview')}
              </Button>
            </Group>
          </Stack>
        </Card>
      ) : null}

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

      <Modal
        opened={approveOpened}
        onClose={() => {
          if (!approveMutation.isPending) {
            setApproveOpened(false);
          }
        }}
        closeOnClickOutside={!approveMutation.isPending}
        closeOnEscape={!approveMutation.isPending}
        withCloseButton={!approveMutation.isPending}
        title={t('approval:detail.approveModal.title')}
        radius="lg"
      >
        <Stack gap="md">
          <Text size="sm" c={tokens.colors.muted}>
            {t('approval:detail.approveModal.subtitle', { ticketNo: ticket.ticket_no })}
          </Text>

          {approveBannerError ? (
            <Alert
              role="alert"
              radius="md"
              styles={{
                root: {
                  backgroundColor: tokens.components['alert-danger'].backgroundColor,
                  color: tokens.components['alert-danger'].textColor,
                  padding: tokens.components['alert-danger'].padding,
                },
                message: {
                  color: tokens.components['alert-danger'].textColor,
                },
              }}
            >
              {approveBannerError}
            </Alert>
          ) : null}

          <Select
            required
            label={t('approval:detail.approveModal.satisfactionLabel')}
            placeholder={t('approval:detail.approveModal.satisfactionPlaceholder')}
            data={satisfactionOptions}
            value={satisfaction}
            error={approveFieldErrors['satisfaction'] ?? null}
            disabled={approveMutation.isPending}
            onChange={(val) => {
              setSatisfaction(val);
              setApproveFieldErrors((prev) => {
                const next = { ...prev };
                delete next['satisfaction'];
                return next;
              });
            }}
          />

          <Textarea
            label={t('approval:detail.approveModal.customerCommentLabel')}
            placeholder={t('approval:detail.approveModal.customerCommentPlaceholder')}
            minRows={2}
            autosize
            value={customerComment}
            error={approveFieldErrors['customer_review_comment'] ?? null}
            disabled={approveMutation.isPending}
            onChange={(event) => {
              setCustomerComment(event.currentTarget.value);
              setApproveFieldErrors((prev) => {
                const next = { ...prev };
                delete next['customer_review_comment'];
                return next;
              });
            }}
          />

          <Textarea
            label={t('approval:detail.approveModal.reviewCommentLabel')}
            placeholder={t('approval:detail.approveModal.reviewCommentPlaceholder')}
            minRows={2}
            autosize
            value={approveReviewComment}
            error={approveFieldErrors['review_comment'] ?? null}
            disabled={approveMutation.isPending}
            onChange={(event) => {
              setApproveReviewComment(event.currentTarget.value);
              setApproveFieldErrors((prev) => {
                const next = { ...prev };
                delete next['review_comment'];
                return next;
              });
            }}
          />

          <Group justify="flex-end" gap="sm">
            <Button
              variant="default"
              className="vpm-touch-control"
              disabled={approveMutation.isPending}
              onClick={() => setApproveOpened(false)}
            >
              {t('approval:detail.approveModal.cancel')}
            </Button>
            <Button
              className="vpm-touch-control"
              loading={approveMutation.isPending}
              disabled={approveMutation.isPending}
              onClick={() => {
                void handleApprove();
              }}
            >
              {t('approval:detail.approveModal.confirm')}
            </Button>
          </Group>
        </Stack>
      </Modal>

      <Modal
        opened={rejectOpened}
        onClose={() => {
          if (!rejectMutation.isPending) {
            setRejectOpened(false);
          }
        }}
        closeOnClickOutside={!rejectMutation.isPending}
        closeOnEscape={!rejectMutation.isPending}
        withCloseButton={!rejectMutation.isPending}
        title={t('approval:detail.rejectModal.title')}
        radius="lg"
      >
        <Stack gap="md">
          <Text size="sm" c={tokens.colors.muted}>
            {t('approval:detail.rejectModal.subtitle', { ticketNo: ticket.ticket_no })}
          </Text>

          {rejectBannerError ? (
            <Alert
              role="alert"
              radius="md"
              styles={{
                root: {
                  backgroundColor: tokens.components['alert-danger'].backgroundColor,
                  color: tokens.components['alert-danger'].textColor,
                  padding: tokens.components['alert-danger'].padding,
                },
                message: {
                  color: tokens.components['alert-danger'].textColor,
                },
              }}
            >
              {rejectBannerError}
            </Alert>
          ) : null}

          <Textarea
            label={t('approval:detail.rejectModal.reasonLabel')}
            placeholder={t('approval:detail.rejectModal.reasonPlaceholder')}
            minRows={3}
            autosize
            value={rejectReason}
            error={rejectFieldError}
            disabled={rejectMutation.isPending}
            onChange={(event) => {
              setRejectReason(event.currentTarget.value);
              setRejectFieldError(null);
            }}
          />

          <Group justify="flex-end" gap="sm">
            <Button
              variant="default"
              className="vpm-touch-control"
              disabled={rejectMutation.isPending}
              onClick={() => setRejectOpened(false)}
            >
              {t('approval:detail.rejectModal.cancel')}
            </Button>
            <Button
              color="red"
              className="vpm-touch-control"
              loading={rejectMutation.isPending}
              disabled={rejectMutation.isPending}
              onClick={() => {
                void handleReject();
              }}
            >
              {t('approval:detail.rejectModal.confirm')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
