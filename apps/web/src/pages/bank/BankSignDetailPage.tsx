import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Divider,
  Group,
  Image,
  Modal,
  Select,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import {
  IconArrowBackUp,
  IconArrowLeft,
  IconCircleCheck,
  IconPencil,
  IconX,
} from '@tabler/icons-react';
import { ApiRequestError, type BankTicketView, type SignBankInput } from '@vpm/api-client';
import { bankSignActions, missingProcessFields } from '@vpm/ticket-rules';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { OvertimeBadge } from '../../components/OvertimeBadge';
import { StatusBadge } from '../../components/StatusBadge';
import { notifyDemoAction } from '../../demo-bridge';
import { useRejectBankTicket, useSignBank } from '../../queries/approvals';
import { useGetBankTicket } from '../../queries/tickets';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { SignaturePad } from '../ktv/SignaturePad';
import { SignStatusList } from '../ktv/SignStatusList';
import { formatVnDate, formatVnDateTime } from '../tickets/format';

interface ValidationIssue {
  path?: Array<string | number>;
  code?: string;
}

interface ActionErrorState {
  message: string;
  recoverable: boolean;
}

interface SignRequest {
  id: number;
  input: SignBankInput;
  idempotencyKey: string;
}

const OUTER_SIGN_FIELDS = new Set([
  'signer_name',
  'signer_position',
  'signer_phone',
  'satisfaction',
  'customer_review_comment',
]);

function isRecoverableStatus(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    (error.status === 403 || error.status === 404 || error.status === 409)
  );
}

function isUncertainWriteError(error: unknown): boolean {
  if (error instanceof ApiRequestError) {
    return error.status === 408 || (error.status >= 500 && error.status < 600);
  }
  return (
    error instanceof TypeError ||
    (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
  );
}

function isTemporaryReloadError(error: Error): boolean {
  if (error instanceof ApiRequestError) {
    return error.status === 408 || (error.status >= 500 && error.status < 600);
  }
  return error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError';
}

function InfoField({ label, value }: { label: string; value: string }) {
  return (
    <Stack gap={2} style={{ minWidth: 0 }}>
      <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
        {label}
      </Text>
      <Text
        fz={tokens.typography['body-lg'].fontSize}
        c={tokens.colors.text}
        style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
      >
        {value}
      </Text>
    </Stack>
  );
}

function BankActionErrorAlert({
  error,
  onReload,
  reloadLabel,
  backLabel,
}: {
  error: ActionErrorState;
  onReload: () => void;
  reloadLabel: string;
  backLabel: string;
}) {
  return (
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
      <Stack gap="xs">
        <Text size="sm" c={tokens.components['alert-danger'].textColor}>
          {error.message}
        </Text>
        {error.recoverable ? (
          <Group gap="xs" wrap="wrap">
            <Button size="xs" variant="default" className="vpm-touch-control" onClick={onReload}>
              {reloadLabel}
            </Button>
            <Button
              component={Link}
              to="/ky-xac-nhan"
              size="xs"
              variant="subtle"
              className="vpm-touch-control"
            >
              {backLabel}
            </Button>
          </Group>
        ) : null}
      </Stack>
    </Alert>
  );
}

export function BankSignDetailPage() {
  const { t } = useTranslation(['bank', 'coord', 'ticket', 'errors', 'common', 'demo']);
  const { roles } = useSession();
  const { id } = useParams();
  const isMobile = useMediaQuery('(max-width: 767px)');

  const parsedId = id && /^\d+$/.test(id) ? Number(id) : null;
  const ticketId = parsedId !== null && parsedId > 0 ? parsedId : null;

  // Lock GET /tickets/:id while submitting or after completion so cleanupAfterBankAction never triggers a refetch
  const [actionLocked, setActionLocked] = useState(false);
  const [pendingSign, setPendingSign] = useState<SignRequest | null>(null);
  const [completedView, setCompletedView] = useState<BankTicketView | null>(null);
  const [visibleTicketId, setVisibleTicketId] = useState<number | null>(null);

  const queryEnabled = ticketId !== null && !actionLocked && !pendingSign && completedView === null;
  const {
    data: ticket,
    isPending,
    isError,
    error,
    refetch,
  } = useGetBankTicket(ticketId, queryEnabled);

  const signMutation = useSignBank();
  const rejectMutation = useRejectBankTicket();

  // Form fields (mobile-first 16px inputs)
  const [signerName, setSignerName] = useState('');
  const [signerPosition, setSignerPosition] = useState('');
  const [signerPhone, setSignerPhone] = useState(() => t('demo:phone', { defaultValue: '' }));
  const [satisfaction, setSatisfaction] = useState<string | null>(null);
  const [customerComment, setCustomerComment] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [bannerError, setBannerError] = useState<ActionErrorState | null>(null);

  // Modals
  const [signModalOpened, setSignModalOpened] = useState(false);
  const [padVersion, setPadVersion] = useState(0);
  const [signModalError, setSignModalError] = useState<ActionErrorState | null>(null);
  const [rejectModalOpened, setRejectModalOpened] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectFieldError, setRejectFieldError] = useState<string | null>(null);
  const [rejectBannerError, setRejectBannerError] = useState<ActionErrorState | null>(null);

  // Bind each Idempotency-Key strictly to the exact serialized SignBankInput payload (including path_d)
  const lastSubmissionRef = useRef<{ payloadKey: string; idempotencyKey: string } | null>(null);

  const satisfactionOptions = useMemo(
    () =>
      (['1', '2', '3', '4', '5'] as const).map((value) => ({
        value,
        label: t(`coord:satisfactionLabels.${value}`),
      })),
    [t],
  );

  const inputStyles = useMemo(
    () => ({
      input: {
        fontSize: tokens.typography['body-lg'].fontSize,
        minHeight: tokens.components['input-ktv'].height,
      },
    }),
    [],
  );

  const dash = t('ticket:emptyValue');

  if (ticketId === null) {
    return (
      <Box w="100%" mx="auto" style={{ maxWidth: tokens.spacing['ktv-column'] }}>
        <Stack gap="md">
          <Button
            component={Link}
            to="/ky-xac-nhan"
            variant="default"
            leftSection={<IconArrowLeft size={18} aria-hidden="true" />}
            className="vpm-touch-control"
            style={{ alignSelf: 'flex-start' }}
          >
            {t('bank:detail.backToList')}
          </Button>
          <Card
            style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
          >
            <Text size="sm" c={tokens.colors.danger}>
              {t('bank:detail.invalidId')}
            </Text>
          </Card>
        </Stack>
      </Box>
    );
  }

  // Result view immediately rendered from BankTicketView returned by sign/reject (zero extra GET)
  if (completedView !== null) {
    const isSigned = completedView.status === 'SUCCESS';
    const alertToken = isSigned
      ? tokens.components['alert-success']
      : tokens.components['alert-warning'];

    return (
      <Box w="100%" mx="auto" style={{ maxWidth: tokens.spacing['ktv-column'] }}>
        <Stack gap="lg" data-testid="bank-sign-result">
          <Card
            style={{
              backgroundColor: tokens.colors.surface,
              borderColor: tokens.colors.border,
            }}
          >
            <Stack gap="md">
              <Group justify="space-between" align="center" wrap="wrap" gap="sm">
                <Text
                  fz={tokens.typography['headline-md'].fontSize}
                  fw={tokens.typography['headline-md'].fontWeight}
                  c={tokens.colors.text}
                  style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
                >
                  {completedView.ticket_no}
                </Text>
                <StatusBadge status={completedView.status} />
              </Group>

              <Alert
                role="status"
                radius="md"
                icon={<IconCircleCheck size={20} aria-hidden="true" />}
                styles={{
                  root: {
                    backgroundColor: alertToken.backgroundColor,
                    color: alertToken.textColor,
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
                <Stack gap={4}>
                  <Text fw={tokens.typography['label-md'].fontWeight} c={alertToken.textColor}>
                    {isSigned
                      ? t('bank:detail.result.signedTitle')
                      : t('bank:detail.result.rejectedTitle')}
                  </Text>
                  <Text size="sm" c={alertToken.textColor}>
                    {isSigned
                      ? t('bank:detail.result.signedDescription', {
                          ticketNo: completedView.ticket_no,
                        })
                      : t('bank:detail.result.rejectedDescription', {
                          ticketNo: completedView.ticket_no,
                        })}
                  </Text>
                </Stack>
              </Alert>

              <Button
                component={Link}
                to="/ky-xac-nhan"
                fullWidth
                className="vpm-touch-control"
                data-testid="bank-result-back-btn"
                leftSection={<IconArrowLeft size={18} aria-hidden="true" />}
              >
                {t('bank:detail.result.backButton')}
              </Button>
            </Stack>
          </Card>
        </Stack>
      </Box>
    );
  }

  if (isPending && !ticket) {
    return (
      <Box w="100%" mx="auto" style={{ maxWidth: tokens.spacing['ktv-column'] }}>
        <LoadingState rows={6} />
      </Box>
    );
  }

  const keepForm = isError && visibleTicketId === ticketId && isTemporaryReloadError(error);
  const nextVisibleId = ticket && (!isError || keepForm) ? ticketId : null;
  if (nextVisibleId !== visibleTicketId) {
    setVisibleTicketId(nextVisibleId);
  }

  if (!ticket || nextVisibleId === null) {
    return (
      <Box w="100%" mx="auto" style={{ maxWidth: tokens.spacing['ktv-column'] }}>
        <Stack gap="md">
          <Button
            component={Link}
            to="/ky-xac-nhan"
            variant="default"
            leftSection={<IconArrowLeft size={18} aria-hidden="true" />}
            className="vpm-touch-control"
            style={{ alignSelf: 'flex-start' }}
          >
            {t('bank:detail.backToList')}
          </Button>
          <ErrorState
            error={error}
            onRetry={() => {
              void refetch();
            }}
          />
        </Stack>
      </Box>
    );
  }

  // Evaluate actions strictly via @vpm/ticket-rules helper for API-scoped BankTicketView
  const { canSign, canReject } = bankSignActions(
    {
      status: ticket.status,
      signature_stage: ticket.signature_stage,
      submission_no: ticket.submission_no,
      signs: ticket.signs,
      missing_fields: missingProcessFields(ticket),
    },
    roles,
  );
  const signLocked = signMutation.isPending || pendingSign !== null;
  const anySaving = signLocked || rejectMutation.isPending;

  const formatApiError = (err: unknown): ActionErrorState => {
    const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
    const baseMsg = t(`errors:${code}`, { defaultValue: t('errors:UNKNOWN') });
    if (err instanceof ApiRequestError && err.status === 422 && err.details) {
      const rawFields = err.details['fields'];
      if (Array.isArray(rawFields) && rawFields.length > 0) {
        const names = rawFields
          .filter((f): f is string => typeof f === 'string')
          .map((f) => t(`ticket:fields.${f}`, { defaultValue: f }))
          .join(', ');
        if (names) {
          return {
            message: t('bank:detail.missingDetails', { message: baseMsg, details: names }),
            recoverable: false,
          };
        }
      }
      const rawMissing = err.details['missing'];
      if (Array.isArray(rawMissing) && rawMissing.length > 0) {
        const names = rawMissing
          .filter((m): m is string => typeof m === 'string')
          .map((m) => t(`bank:detail.signatureNames.${m}`, { defaultValue: m }))
          .join(', ');
        if (names) {
          return {
            message: t('bank:detail.missingDetails', { message: baseMsg, details: names }),
            recoverable: false,
          };
        }
      }
    }
    return { message: baseMsg, recoverable: isRecoverableStatus(err) };
  };

  const validateBeforeSign = (): boolean => {
    const errors: Record<string, string> = {};
    if (signerName.trim().length === 0) {
      errors['signer_name'] = t('bank:detail.form.signerNameRequired');
    }
    if (signerPosition.trim().length === 0) {
      errors['signer_position'] = t('bank:detail.form.signerPositionRequired');
    }
    if (signerPhone.trim().length === 0) {
      errors['signer_phone'] = t('bank:detail.form.signerPhoneRequired');
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleOpenSignModal = () => {
    setBannerError(null);
    setSignModalError(null);
    if (!validateBeforeSign()) {
      return;
    }
    setSignModalOpened(true);
  };

  const cancelSign = () => {
    if (signLocked) return;
    setSignModalOpened(false);
    setPadVersion((version) => version + 1);
    lastSubmissionRef.current = null;
  };

  const handleConfirmSign = (pathD: string) => {
    if (signLocked) return;
    const commentTrim = customerComment.trim();
    const input: SignBankInput = {
      stage: 'APPROVAL',
      signer_type: 'CUSTOMER',
      signer_name: signerName.trim(),
      signer_position: signerPosition.trim(),
      signer_phone: signerPhone.trim(),
      path_d: pathD,
      satisfaction: satisfaction ? Number(satisfaction) : null,
      customer_review_comment: commentTrim.length > 0 ? commentTrim : null,
    };

    const payloadKey = JSON.stringify(input);
    const idempotencyKey =
      lastSubmissionRef.current?.payloadKey === payloadKey
        ? lastSubmissionRef.current.idempotencyKey
        : crypto.randomUUID();
    lastSubmissionRef.current = { payloadKey, idempotencyKey };
    void submitSign({ id: ticket.id, input, idempotencyKey });
  };

  const submitSign = async (request: SignRequest) => {
    setBannerError(null);
    setSignModalError(null);
    setFieldErrors({});
    setActionLocked(true);
    try {
      const updated = await signMutation.mutateAsync(request);
      lastSubmissionRef.current = null;
      setPendingSign(null);
      setSignModalOpened(false);
      setCompletedView(updated);
      notifyDemoAction({
        kind: 'SIGNED',
        ticket_id: updated.id,
        ticket_no: updated.ticket_no,
      });
    } catch (err: unknown) {
      // A successful write can also lose its response while parsing the 201 body.
      // Only replay the original request until the outcome is known.
      if (isUncertainWriteError(err) || err instanceof SyntaxError) {
        setPendingSign(request);
        setSignModalError(formatApiError(err));
        return;
      }
      setPendingSign(null);
      setActionLocked(false);
      if (err instanceof ApiRequestError && err.code === 'VALIDATION_FAILED') {
        const issues = err.details?.['issues'];
        const outerErrors: Record<string, string> = {};
        let hasPadOrUnknownIssue = false;

        if (Array.isArray(issues) && issues.length > 0) {
          for (const raw of issues as ValidationIssue[]) {
            const field = raw.path?.[0];
            if (typeof field === 'string' && OUTER_SIGN_FIELDS.has(field)) {
              if (!(field in outerErrors)) {
                outerErrors[field] = t('bank:detail.form.fieldInvalid');
              }
            } else {
              hasPadOrUnknownIssue = true;
            }
          }
        } else {
          hasPadOrUnknownIssue = true;
        }

        setFieldErrors(outerErrors);
        if (hasPadOrUnknownIssue) {
          // Keep SignaturePad modal open so drawn strokes and payload-bound key are preserved
          setSignModalError({ message: t('errors:VALIDATION_FAILED'), recoverable: false });
        } else {
          // Only outer form fields failed: close modal (keepMounted preserves strokes) so user can fix fields
          setSignModalOpened(false);
        }
      } else {
        // Keep SignaturePad modal open so strokes & payload-bound key are preserved for immediate retry
        setSignModalError(formatApiError(err));
      }
    }
  };

  const handleOpenRejectModal = () => {
    setRejectFieldError(null);
    setRejectBannerError(null);
    setRejectModalOpened(true);
  };

  const cancelReject = () => {
    if (rejectMutation.isPending) return;
    setRejectModalOpened(false);
    setRejectReason('');
  };

  const handleConfirmReject = async () => {
    setRejectFieldError(null);
    setRejectBannerError(null);
    const trimmed = rejectReason.trim();

    setActionLocked(true);
    try {
      const updated = await rejectMutation.mutateAsync({
        id: ticket.id,
        input: { comment: trimmed.length > 0 ? trimmed : null },
      });
      setRejectModalOpened(false);
      setCompletedView(updated);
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
      if (!isUncertainWriteError(err)) {
        setActionLocked(false);
      }
      if (err instanceof ApiRequestError && err.code === 'VALIDATION_FAILED') {
        const issues = err.details?.['issues'];
        let hasCommentError = false;
        let hasUnmappedIssue = false;

        if (Array.isArray(issues) && issues.length > 0) {
          for (const raw of issues as ValidationIssue[]) {
            if (raw.path?.[0] === 'comment') {
              hasCommentError = true;
            } else {
              hasUnmappedIssue = true;
            }
          }
        } else {
          hasUnmappedIssue = true;
        }

        if (hasCommentError) {
          setRejectFieldError(t('bank:detail.form.fieldInvalid'));
        }
        if (hasUnmappedIssue || !hasCommentError) {
          setRejectBannerError({ message: t('errors:VALIDATION_FAILED'), recoverable: false });
        }
      } else {
        setRejectBannerError(formatApiError(err));
      }
    }
  };

  const primaryToken = tokens.components['button-ktv-primary'];

  return (
    <Box
      w="100%"
      mx="auto"
      data-testid="bank-detail-container"
      style={{ maxWidth: tokens.spacing['ktv-column'] }}
    >
      <Stack gap="md">
        <Button
          component={Link}
          to="/ky-xac-nhan"
          variant="default"
          leftSection={<IconArrowLeft size={18} aria-hidden="true" />}
          className="vpm-touch-control"
          style={{ alignSelf: 'flex-start' }}
        >
          {t('bank:detail.backToList')}
        </Button>

        {keepForm ? (
          <ErrorState
            error={error}
            onRetry={() => {
              void refetch();
            }}
          />
        ) : null}

        {/* Header */}
        <Card
          style={{
            backgroundColor: tokens.colors.surface,
            borderColor: tokens.colors.border,
          }}
        >
          <Stack gap="xs" style={{ minWidth: 0 }}>
            <Group gap="xs" align="center" wrap="wrap">
              <Text
                fz={tokens.typography['headline-md'].fontSize}
                fw={tokens.typography['headline-md'].fontWeight}
                c={tokens.colors.text}
                style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
              >
                {ticket.ticket_no}
              </Text>
              <StatusBadge status={ticket.status} />
              <OvertimeBadge is_overtime={ticket.is_overtime} />
            </Group>
            <Text
              size="sm"
              c={tokens.colors.muted}
              style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
            >
              {ticket.customer_name}
              {' · '}
              {ticket.branch_name}
            </Text>
          </Stack>
        </Card>

        {/* Equipment & Fault summary (BankTicketView fields only) */}
        <Card
          style={{
            backgroundColor: tokens.colors.surface,
            borderColor: tokens.colors.border,
          }}
        >
          <Stack gap="md" style={{ minWidth: 0 }}>
            <Title order={3}>{t('bank:detail.sections.summary')}</Title>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
              <InfoField label={t('ticket:fields.branch_address')} value={ticket.branch_address} />
              <InfoField label={t('ticket:fields.equipment_type')} value={ticket.equipment_type} />
              <InfoField label={t('ticket:fields.serial_no')} value={ticket.serial_no} />
              <InfoField
                label={t('ticket:fields.terminal_no')}
                value={ticket.terminal_no ?? dash}
              />
              <InfoField
                label={t('ticket:fields.tower')}
                value={ticket.tower ? t(`coord:towers.${ticket.tower}`) : dash}
              />
              <InfoField
                label={t('ticket:fields.warranty_end')}
                value={formatVnDate(ticket.warranty_end, dash)}
              />
              <InfoField
                label={t('ticket:fields.ticket_type')}
                value={t(`coord:ticketTypes.${ticket.ticket_type}`)}
              />
              <InfoField
                label={t('ticket:fields.call_in_time')}
                value={formatVnDateTime(ticket.call_in_time, dash)}
              />
              <InfoField
                label={t('ticket:fields.contact_name')}
                value={ticket.contact_name ?? dash}
              />
              <InfoField
                label={t('ticket:fields.contact_phone')}
                value={ticket.contact_phone ?? dash}
              />
            </SimpleGrid>
            <Divider color={tokens.colors.border} />
            <InfoField
              label={t('ticket:fields.fault_description')}
              value={ticket.fault_description}
            />
          </Stack>
        </Card>

        {/* Processing info */}
        <Card
          style={{
            backgroundColor: tokens.colors.surface,
            borderColor: tokens.colors.border,
          }}
        >
          <Stack gap="md" style={{ minWidth: 0 }}>
            <Title order={3}>{t('bank:detail.sections.processing')}</Title>
            {!ticket.engineer_name &&
            !ticket.problem_description &&
            !ticket.service_details &&
            !ticket.fault_cause &&
            !ticket.solution_status ? (
              <EmptyState message={t('bank:detail.emptyProcessing')} />
            ) : (
              <Stack gap="sm" style={{ minWidth: 0 }}>
                <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                  <InfoField
                    label={t('ticket:fields.engineer_name')}
                    value={ticket.engineer_name ?? dash}
                  />
                  <InfoField
                    label={t('coord:detail.timestamps.completion_time')}
                    value={formatVnDateTime(ticket.completion_time, dash)}
                  />
                  <InfoField
                    label={t('ticket:fields.fault_cause')}
                    value={
                      ticket.fault_cause ? t(`ticket:faultCauses.${ticket.fault_cause}`) : dash
                    }
                  />
                  <InfoField
                    label={t('ticket:fields.solution_status')}
                    value={
                      ticket.solution_status
                        ? t(`ticket:solutionStatuses.${ticket.solution_status}`)
                        : dash
                    }
                  />
                </SimpleGrid>
                <InfoField
                  label={t('ticket:fields.problem_description')}
                  value={ticket.problem_description ?? dash}
                />
                <InfoField
                  label={t('ticket:fields.service_details')}
                  value={ticket.service_details ?? dash}
                />
              </Stack>
            )}
          </Stack>
        </Card>

        {/* Parts */}
        <Card
          style={{
            backgroundColor: tokens.colors.surface,
            borderColor: tokens.colors.border,
          }}
        >
          <Stack gap="md" style={{ minWidth: 0 }}>
            <Title order={3}>{t('bank:detail.sections.parts')}</Title>
            {ticket.parts.length === 0 ? (
              <EmptyState message={t('bank:detail.emptyParts')} />
            ) : (
              <Stack gap="sm">
                {ticket.parts.map((part) => (
                  <Card
                    key={part.id}
                    p="sm"
                    radius="md"
                    style={{
                      backgroundColor: tokens.colors.background,
                      borderColor: tokens.colors.border,
                    }}
                  >
                    <Group justify="space-between" wrap="wrap" gap="xs">
                      <Badge
                        variant="filled"
                        radius="xl"
                        styles={{
                          root: {
                            backgroundColor:
                              part.kind === 'REPLACE'
                                ? tokens.colors['info-soft']
                                : tokens.colors['warning-soft'],
                            color:
                              part.kind === 'REPLACE' ? tokens.colors.info : tokens.colors.warning,
                            textTransform: 'none',
                          },
                        }}
                      >
                        {t(`coord:detail.partKinds.${part.kind}`)}
                      </Badge>
                      <Text
                        size="sm"
                        fw={tokens.typography['label-md'].fontWeight}
                        style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
                      >
                        {`× ${part.qty}`}
                      </Text>
                    </Group>
                    <Text
                      size="sm"
                      fw={tokens.typography['label-md'].fontWeight}
                      mt={4}
                      style={{
                        fontFamily: tokens.typography['code-sm'].fontFamily,
                        overflowWrap: 'anywhere',
                        wordBreak: 'break-word',
                      }}
                    >
                      {part.sparepart_code}
                    </Text>
                    <Text
                      size="sm"
                      c={tokens.colors.muted}
                      style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
                    >
                      {part.description}
                    </Text>
                  </Card>
                ))}
              </Stack>
            )}
          </Stack>
        </Card>

        {/* Photos */}
        <Card
          style={{
            backgroundColor: tokens.colors.surface,
            borderColor: tokens.colors.border,
          }}
        >
          <Stack gap="md">
            <Title order={3}>{t('bank:detail.sections.photos')}</Title>
            {ticket.files.length === 0 ? (
              <EmptyState message={t('bank:detail.emptyPhotos')} />
            ) : (
              <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="sm">
                {ticket.files.map((file) => (
                  <Card
                    key={file.id}
                    p="xs"
                    radius="md"
                    style={{
                      backgroundColor: tokens.colors.background,
                      borderColor: tokens.colors.border,
                    }}
                  >
                    <Image
                      src={file.url}
                      alt={t('bank:detail.photoAlt', { id: file.id })}
                      radius="sm"
                      h={120}
                      fit="cover"
                    />
                  </Card>
                ))}
              </SimpleGrid>
            )}
          </Stack>
        </Card>

        {/* Field signatures (reusing SignStatusList) */}
        <Card
          style={{
            backgroundColor: tokens.colors.surface,
            borderColor: tokens.colors.border,
          }}
        >
          <Stack gap="md">
            <Title order={3}>{t('bank:detail.sections.fieldSigns')}</Title>
            <SignStatusList
              signatureStage={ticket.signature_stage}
              signs={ticket.signs}
              canSignField={false}
            />
          </Stack>
        </Card>

        {/* Bank signer form */}
        {canSign || canReject ? (
          <Card
            style={{
              backgroundColor: tokens.colors.surface,
              borderColor: tokens.colors.border,
            }}
          >
            <Stack gap="md">
              <Title order={3}>{t('bank:detail.sections.bankSign')}</Title>

              {bannerError ? (
                <BankActionErrorAlert
                  error={bannerError}
                  onReload={() => {
                    setBannerError(null);
                    void refetch();
                  }}
                  reloadLabel={t('bank:detail.reload')}
                  backLabel={t('bank:detail.backToList')}
                />
              ) : null}

              {canSign ? (
                <Stack gap="sm">
                  <TextInput
                    required
                    label={t('bank:detail.form.signerNameLabel')}
                    placeholder={t('bank:detail.form.signerNamePlaceholder')}
                    value={signerName}
                    error={fieldErrors['signer_name'] ?? null}
                    disabled={anySaving}
                    styles={inputStyles}
                    onChange={(event) => {
                      setSignerName(event.currentTarget.value);
                      setFieldErrors((prev) => {
                        const next = { ...prev };
                        delete next['signer_name'];
                        return next;
                      });
                    }}
                  />

                  <TextInput
                    required
                    label={t('bank:detail.form.signerPositionLabel')}
                    placeholder={t('bank:detail.form.signerPositionPlaceholder')}
                    value={signerPosition}
                    error={fieldErrors['signer_position'] ?? null}
                    disabled={anySaving}
                    styles={inputStyles}
                    onChange={(event) => {
                      setSignerPosition(event.currentTarget.value);
                      setFieldErrors((prev) => {
                        const next = { ...prev };
                        delete next['signer_position'];
                        return next;
                      });
                    }}
                  />

                  <TextInput
                    required
                    label={t('bank:detail.form.signerPhoneLabel')}
                    placeholder={t('bank:detail.form.signerPhonePlaceholder')}
                    value={signerPhone}
                    error={fieldErrors['signer_phone'] ?? null}
                    disabled={anySaving}
                    styles={inputStyles}
                    onChange={(event) => {
                      setSignerPhone(event.currentTarget.value);
                      setFieldErrors((prev) => {
                        const next = { ...prev };
                        delete next['signer_phone'];
                        return next;
                      });
                    }}
                  />

                  <Select
                    rightSectionWidth={48}
                    rightSectionPointerEvents={satisfaction !== null ? 'all' : 'none'}
                    rightSection={
                      satisfaction !== null ? (
                        <ActionIcon
                          type="button"
                          variant="subtle"
                          color="gray"
                          className="vpm-touch-control"
                          aria-label={t('bank:detail.form.clearSatisfaction')}
                          disabled={anySaving}
                          onClick={(event) => {
                            event.stopPropagation();
                            setSatisfaction(null);
                          }}
                          style={{
                            minWidth: tokens.spacing['touch-target'],
                            minHeight: tokens.spacing['touch-target'],
                          }}
                        >
                          <IconX size={16} aria-hidden="true" />
                        </ActionIcon>
                      ) : undefined
                    }
                    label={t('bank:detail.form.satisfactionLabel')}
                    placeholder={t('bank:detail.form.satisfactionPlaceholder')}
                    data={satisfactionOptions}
                    value={satisfaction}
                    error={fieldErrors['satisfaction'] ?? null}
                    disabled={anySaving}
                    styles={inputStyles}
                    onChange={(val) => {
                      setSatisfaction(val);
                    }}
                  />

                  <Textarea
                    label={t('bank:detail.form.commentLabel')}
                    placeholder={t('bank:detail.form.commentPlaceholder')}
                    minRows={2}
                    autosize
                    value={customerComment}
                    error={fieldErrors['customer_review_comment'] ?? null}
                    disabled={anySaving}
                    styles={{
                      input: {
                        fontSize: tokens.typography['body-lg'].fontSize,
                      },
                    }}
                    onChange={(event) => {
                      setCustomerComment(event.currentTarget.value);
                      setFieldErrors((prev) => {
                        const next = { ...prev };
                        delete next['customer_review_comment'];
                        return next;
                      });
                    }}
                  />

                  <Button
                    type="button"
                    fullWidth
                    radius="lg"
                    className="vpm-touch-control"
                    data-testid="bank-sign-open-btn"
                    leftSection={<IconPencil size={18} aria-hidden="true" />}
                    disabled={anySaving}
                    onClick={handleOpenSignModal}
                    styles={{
                      root: {
                        minHeight: primaryToken.height,
                        height: primaryToken.height,
                        borderRadius: primaryToken.rounded,
                        fontSize: primaryToken.typography.fontSize,
                        fontWeight: primaryToken.typography.fontWeight,
                      },
                    }}
                  >
                    {t('bank:detail.form.signButton')}
                  </Button>
                </Stack>
              ) : null}

              {canReject ? (
                <Button
                  type="button"
                  fullWidth
                  variant="outline"
                  color="red"
                  className="vpm-touch-control"
                  data-testid="bank-reject-open-btn"
                  leftSection={<IconArrowBackUp size={18} aria-hidden="true" />}
                  disabled={anySaving}
                  onClick={handleOpenRejectModal}
                  styles={{
                    root: {
                      minHeight: tokens.spacing['touch-target'],
                    },
                  }}
                >
                  {t('bank:detail.form.rejectButton')}
                </Button>
              ) : null}
            </Stack>
          </Card>
        ) : null}

        {/* SignaturePad Modal (keepMounted preserves drawn strokes across outer-field fixes & reload) */}
        <Modal
          opened={signModalOpened}
          keepMounted
          fullScreen={Boolean(isMobile)}
          size="lg"
          radius={isMobile ? 0 : 'lg'}
          onClose={cancelSign}
          closeOnClickOutside={!signLocked}
          closeOnEscape={!signLocked}
          withCloseButton={!signLocked}
          closeButtonProps={{
            className: 'vpm-touch-control',
            'aria-label': t('common:close'),
            style: {
              minWidth: tokens.spacing['touch-target'],
              minHeight: tokens.spacing['touch-target'],
            },
          }}
          title={t('bank:detail.signModal.title')}
        >
          <Stack gap="md">
            <Text size="sm" c={tokens.colors.muted}>
              {t('bank:detail.signModal.subtitle', { ticketNo: ticket.ticket_no })}
            </Text>

            {signModalError ? (
              <BankActionErrorAlert
                error={signModalError}
                onReload={() => {
                  setSignModalOpened(false);
                  setSignModalError(null);
                  setActionLocked(false);
                  void refetch();
                }}
                reloadLabel={t('bank:detail.reload')}
                backLabel={t('bank:detail.backToList')}
              />
            ) : null}

            <SignaturePad
              key={`${ticket.id}-${padVersion}`}
              submitting={signMutation.isPending}
              onCancel={cancelSign}
              onDone={handleConfirmSign}
              onRetry={pendingSign ? () => void submitSign(pendingSign) : undefined}
            />
          </Stack>
        </Modal>

        {/* Reject Modal */}
        <Modal
          opened={rejectModalOpened}
          onClose={cancelReject}
          closeOnClickOutside={!rejectMutation.isPending}
          closeOnEscape={!rejectMutation.isPending}
          withCloseButton={!rejectMutation.isPending}
          closeButtonProps={{
            className: 'vpm-touch-control',
            'aria-label': t('common:close'),
            style: {
              minWidth: tokens.spacing['touch-target'],
              minHeight: tokens.spacing['touch-target'],
            },
          }}
          title={t('bank:detail.rejectModal.title')}
          radius="lg"
        >
          <Stack gap="md">
            <Text size="sm" c={tokens.colors.muted}>
              {t('bank:detail.rejectModal.subtitle', { ticketNo: ticket.ticket_no })}
            </Text>

            {rejectBannerError ? (
              <BankActionErrorAlert
                error={rejectBannerError}
                onReload={() => {
                  setRejectModalOpened(false);
                  setRejectBannerError(null);
                  setActionLocked(false);
                  void refetch();
                }}
                reloadLabel={t('bank:detail.reload')}
                backLabel={t('bank:detail.backToList')}
              />
            ) : null}

            <Textarea
              label={t('bank:detail.rejectModal.reasonLabel')}
              placeholder={t('bank:detail.rejectModal.reasonPlaceholder')}
              minRows={3}
              autosize
              value={rejectReason}
              error={rejectFieldError}
              disabled={rejectMutation.isPending}
              styles={{
                input: {
                  fontSize: tokens.typography['body-lg'].fontSize,
                },
              }}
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
                onClick={cancelReject}
              >
                {t('bank:detail.rejectModal.cancel')}
              </Button>
              <Button
                color="red"
                className="vpm-touch-control"
                loading={rejectMutation.isPending}
                disabled={rejectMutation.isPending}
                onClick={() => {
                  void handleConfirmReject();
                }}
              >
                {t('bank:detail.rejectModal.confirm')}
              </Button>
            </Group>
          </Stack>
        </Modal>
      </Stack>
    </Box>
  );
}
