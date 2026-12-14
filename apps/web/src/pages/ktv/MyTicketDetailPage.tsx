import {
  Alert,
  Box,
  Button,
  Card,
  Divider,
  Group,
  Modal,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertTriangle, IconArrowLeft, IconPencil, IconPhoneCall } from '@tabler/icons-react';
import {
  ApiRequestError,
  MASKED_PHONE_RE,
  type SignFieldInput,
  type TicketDetail,
  type TransitionTargetStatus,
} from '@vpm/api-client';
import type { TicketStatus } from '@vpm/shared';
import {
  buttonsFor,
  canTransition,
  missingProcessFields,
  missingSignatures,
  type MissingSignature,
  type ProcessField,
  type RuleActor,
  type RuleTicket,
  type TicketButton,
} from '@vpm/ticket-rules';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { OvertimeBadge } from '../../components/OvertimeBadge';
import { StatusBadge } from '../../components/StatusBadge';
import { TicketHistory } from '../../components/TicketHistory';
import { TicketLogs } from '../../components/TicketLogs';
import { notifyDemoAction } from '../../demo-bridge';
import {
  useGetTicket,
  useSignField,
  useTransitionTicket,
  useUpdateTicket,
} from '../../queries/tickets';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { PartsEditor } from './PartsEditor';
import { PhotoPicker } from './PhotoPicker';
import { ProcessForm, type ProcessFormValues } from './ProcessForm';
import { SignaturePad } from './SignaturePad';
import { SignStatusList } from './SignStatusList';
import { SubmitBar } from './SubmitBar';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

function formatVnDateTime(iso: string | null): string | null {
  if (!iso) {
    return null;
  }
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  const shifted = new Date(ms + VN_OFFSET_MS);
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = String(shifted.getUTCFullYear()).padStart(4, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const min = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}

const PRIMARY_TRANSITION_MAP: Partial<Record<TicketButton, TransitionTargetStatus>> = {
  RECEIVE: 'RECEIVING',
  SET_OFF: 'STARTOFF',
  ARRIVE: 'ARRIVED',
  START: 'SOLVING',
  COMPLETE: 'SOLVED',
  RECOMPLETE: 'SOLVED',
  SUBMIT: 'APPROVAL',
};

const OFFICIAL_ONLY_BUTTONS: ReadonlySet<TicketButton> = new Set([
  'PAUSE',
  'EDIT_APPOINTMENT',
  'EDIT_TIMES',
  'CALL_BRANCH',
]);

const PROCESSING_VISIBLE_STATUSES: ReadonlySet<TicketStatus> = new Set([
  'SOLVING',
  'SOLVED',
  'REJECTED',
  'APPROVAL',
  'SUCCESS',
]);

const SIGN_VISIBLE_STATUSES: ReadonlySet<TicketStatus> = new Set([
  'SOLVED',
  'REJECTED',
  'APPROVAL',
  'SUCCESS',
]);

const CALL_BRANCH_STATUSES: ReadonlySet<TicketStatus> = new Set([
  'ASSIGN',
  'RECEIVING',
  'STARTOFF',
]);

type ActionBanner =
  | { kind: 'missing-fields'; fields: ProcessField[] }
  | { kind: 'missing-signatures'; missing: MissingSignature[] }
  | { kind: 'api-error'; code: string };

function parseTicketId(raw: string | undefined): number | null {
  if (!raw || !/^[1-9]\d*$/.test(raw)) {
    return null;
  }
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function getLatestRejectionNote(ticket: TicketDetail): {
  note: string | null;
  userName: string | null;
  at: string;
} | null {
  for (let i = ticket.steps.length - 1; i >= 0; i -= 1) {
    const step = ticket.steps[i]!;
    if (step.status === 'REJECTED') {
      return { note: step.note, userName: step.user_name, at: step.at };
    }
  }
  return null;
}

export function MyTicketDetailPage() {
  const { t } = useTranslation(['ktv', 'ticket', 'errors', 'common']);
  const params = useParams();
  const ticketId = parseTicketId(params['id']);
  const { me, roles } = useSession();

  const { data: ticket, isPending, isError, error, refetch } = useGetTicket(ticketId);
  const updateTicketMutation = useUpdateTicket();
  const transitionMutation = useTransitionTicket();
  const signFieldMutation = useSignField();

  const firstInputRef = useRef<HTMLTextAreaElement | null>(null);
  const actionBannerRef = useRef<HTMLDivElement | null>(null);
  const signIdemRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const [draftState, setDraftState] = useState<{
    ticketId: number;
    status: TicketStatus;
    values: ProcessFormValues;
  } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ProcessField, string>>>({});
  const [actionBanner, setActionBanner] = useState<ActionBanner | null>(null);

  const [signModalOpen, setSignModalOpen] = useState(false);
  const [signModalSigner, setSignModalSigner] = useState<'ENG' | 'CUSTOMER'>('ENG');
  const [signerName, setSignerName] = useState('');
  const [signerPosition, setSignerPosition] = useState('');
  const [signerPhone, setSignerPhone] = useState('');
  const [signerFieldErrors, setSignerFieldErrors] = useState<{
    name?: string;
    position?: string;
    phone?: string;
  }>({});
  const [signModalError, setSignModalError] = useState<string | null>(null);

  const serverFormValues = useMemo<ProcessFormValues>(
    () => ({
      problem_description: ticket?.problem_description ?? '',
      service_details: ticket?.service_details ?? '',
      fault_cause: ticket?.fault_cause ?? null,
      solution_status: ticket?.solution_status ?? null,
    }),
    [
      ticket?.problem_description,
      ticket?.service_details,
      ticket?.fault_cause,
      ticket?.solution_status,
    ],
  );

  const formValues: ProcessFormValues =
    ticket && draftState && draftState.ticketId === ticket.id && draftState.status === ticket.status
      ? draftState.values
      : serverFormValues;

  const handleFormChange = (next: ProcessFormValues) => {
    if (!ticket) {
      return;
    }
    setDraftState({ ticketId: ticket.id, status: ticket.status, values: next });
    setFieldErrors((prev) => {
      const updated = { ...prev };
      if (next.problem_description.trim()) {
        delete updated.problem_description;
      }
      if (next.service_details.trim()) {
        delete updated.service_details;
      }
      if (next.fault_cause) {
        delete updated.fault_cause;
      }
      if (next.solution_status) {
        delete updated.solution_status;
      }
      return updated;
    });
  };

  if (ticketId === null) {
    return (
      <Stack gap="md">
        <Button
          component={Link}
          to="/viec-cua-toi"
          variant="subtle"
          className="vpm-touch-control"
          leftSection={<IconArrowLeft size={18} aria-hidden="true" />}
          style={{ alignSelf: 'flex-start' }}
        >
          {t('ktv:detail.backToList')}
        </Button>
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
          {t('ktv:detail.invalidId')}
        </Alert>
      </Stack>
    );
  }

  if (isPending) {
    return (
      <Stack gap="md">
        <LoadingState rows={6} />
      </Stack>
    );
  }

  if (isError || !ticket) {
    return (
      <Stack gap="md">
        <Button
          component={Link}
          to="/viec-cua-toi"
          variant="subtle"
          className="vpm-touch-control"
          leftSection={<IconArrowLeft size={18} aria-hidden="true" />}
          style={{ alignSelf: 'flex-start' }}
        >
          {t('ktv:detail.backToList')}
        </Button>
        <ErrorState
          error={error}
          onRetry={() => {
            void refetch();
          }}
        />
      </Stack>
    );
  }

  const missingNow = missingProcessFields(formValues);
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
    missing_fields: missingNow,
  };

  const ruleActor: RuleActor = {
    user_id: me?.id ?? -1,
    roles,
    station_ids: me ? (me.stations.all ? 'ALL' : me.stations.ids) : [],
    led_team_engineer_ids: [],
    customer_id: null,
    branch_ids: [],
  };

  const rawButtons = buttonsFor(ruleTicket, ruleActor);
  // B5: Bản mẫu AT_APPROVAL không ký hiện trường, không hiện nút SIGN/RESIGN
  const availableButtons =
    ticket.signature_stage === 'AT_APPROVAL'
      ? rawButtons.filter((b) => b !== 'SIGN' && b !== 'RESIGN')
      : rawButtons;

  const primaryButton = availableButtons.find((b) => b in PRIMARY_TRANSITION_MAP) ?? null;

  // Mỗi thao tác chỉ hiện một lần: ADD_PART nằm trong PartsEditor, TAKE_PHOTO nằm trong PhotoPicker
  const secondaryButtons = availableButtons.filter(
    (b) => b !== primaryButton && b !== 'ADD_PART' && b !== 'TAKE_PHOTO',
  );

  const isEditingStatus =
    (ticket.status === 'SOLVING' || ticket.status === 'REJECTED') && availableButtons.length > 0;
  const showProcessingSections = PROCESSING_VISIBLE_STATUSES.has(ticket.status);
  const showSignSection = SIGN_VISIBLE_STATUSES.has(ticket.status);
  const canSignField =
    (ticket.status === 'SOLVED' || ticket.status === 'REJECTED') &&
    ticket.signature_stage !== 'AT_APPROVAL' &&
    (availableButtons.includes('SIGN') || availableButtons.includes('RESIGN'));

  const openSignModal = (signerType: 'ENG' | 'CUSTOMER') => {
    setSignModalError(null);
    setSignerFieldErrors({});
    signIdemRef.current = null;
    if (signerType === 'CUSTOMER') {
      const existingCustomerSign = ticket.signs.find(
        (s) => s.stage === 'SOLVED' && s.signer_type === 'CUSTOMER' && s.invalidated_at === null,
      );
      setSignerName(existingCustomerSign?.signer_name ?? '');
      setSignerPosition(existingCustomerSign?.signer_position ?? '');
      setSignerPhone(existingCustomerSign?.signer_phone ?? t('demo:phone', { defaultValue: '' }));
    }
    setSignModalSigner(signerType);
    setSignModalOpen(true);
  };

  const closeSignModal = () => {
    setSignModalOpen(false);
    setSignModalError(null);
    setSignerFieldErrors({});
    signIdemRef.current = null;
  };

  const openNextMissingSignOrScroll = () => {
    const missing = missingSignatures(ruleTicket, 'APPROVAL');
    if (missing.includes('FIELD_ENG')) {
      openSignModal('ENG');
      return;
    }
    if (missing.includes('FIELD_CUSTOMER')) {
      openSignModal('CUSTOMER');
      return;
    }
    document.getElementById('sign-section')?.scrollIntoView({ behavior: 'smooth' });
  };

  const handleSignDone = (pathD: string) => {
    if (!signModalOpen) {
      return;
    }
    setSignModalError(null);

    if (signModalSigner === 'CUSTOMER') {
      const nextErrors: { name?: string; position?: string; phone?: string } = {};
      const trimmedName = signerName.trim();
      const trimmedPosition = signerPosition.trim();
      const trimmedPhone = signerPhone.trim();

      if (!trimmedName) {
        nextErrors.name = t('ktv:signatures.signerNameRequired');
      }
      if (!trimmedPosition) {
        nextErrors.position = t('ktv:signatures.signerPositionRequired');
      }
      if (trimmedPhone && !MASKED_PHONE_RE.test(trimmedPhone)) {
        nextErrors.phone = t('ktv:signatures.signerPhoneInvalid');
      }

      if (Object.keys(nextErrors).length > 0) {
        setSignerFieldErrors(nextErrors);
        return;
      }
      setSignerFieldErrors({});

      const input: SignFieldInput = {
        stage: 'SOLVED',
        signer_type: 'CUSTOMER',
        signer_name: trimmedName,
        signer_position: trimmedPosition,
        signer_phone: trimmedPhone || null,
        path_d: pathD,
      };
      void submitFieldSign(input);
      return;
    }

    const input: SignFieldInput = {
      stage: 'SOLVED',
      signer_type: 'ENG',
      path_d: pathD,
    };
    void submitFieldSign(input);
  };

  const submitFieldSign = async (input: SignFieldInput) => {
    const fingerprint = JSON.stringify(input);
    if (!signIdemRef.current || signIdemRef.current.fingerprint !== fingerprint) {
      signIdemRef.current = { fingerprint, key: crypto.randomUUID() };
    }
    try {
      await signFieldMutation.mutateAsync({
        id: ticket.id,
        input,
        idempotencyKey: signIdemRef.current.key,
      });
      setActionBanner(null);
      closeSignModal();
    } catch (err) {
      const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
      setSignModalError(t(`errors:${code}`, { defaultValue: t('errors:UNKNOWN') }));
    }
  };

  const handleSecondaryClick = (btn: TicketButton) => {
    if (OFFICIAL_ONLY_BUTTONS.has(btn)) {
      notifications.show({
        message: t('ktv:detail.officialOnly'),
        color: 'blue',
      });
      return;
    }
    if (btn === 'EDIT') {
      document.getElementById('process-form')?.scrollIntoView({ behavior: 'smooth' });
      firstInputRef.current?.focus();
      return;
    }
    if (btn === 'SIGN') {
      openNextMissingSignOrScroll();
      return;
    }
    if (btn === 'RESIGN') {
      document.getElementById('sign-section')?.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const handlePrimaryAction = async () => {
    if (!primaryButton) {
      return;
    }
    const targetStatus = PRIMARY_TRANSITION_MAP[primaryButton];
    if (!targetStatus) {
      return;
    }

    setActionBanner(null);

    if (primaryButton === 'COMPLETE' || primaryButton === 'RECOMPLETE') {
      const missing = missingProcessFields(formValues);
      if (missing.length > 0) {
        const nextErrors: Partial<Record<ProcessField, string>> = {};
        for (const field of missing) {
          nextErrors[field] = t('ktv:process.requiredError');
        }
        setFieldErrors(nextErrors);
        setActionBanner({ kind: 'missing-fields', fields: missing });
        document.getElementById('process-form')?.scrollIntoView({ behavior: 'smooth' });
        return;
      }

      try {
        await updateTicketMutation.mutateAsync({
          id: ticket.id,
          input: {
            problem_description: formValues.problem_description.trim() || null,
            service_details: formValues.service_details.trim() || null,
            fault_cause: formValues.fault_cause,
            solution_status: formValues.solution_status,
          },
        });
      } catch (err) {
        const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
        setActionBanner({ kind: 'api-error', code });
        return;
      }

      try {
        await transitionMutation.mutateAsync({
          id: ticket.id,
          input: { to: 'SOLVED' },
        });
        setFieldErrors({});
        setDraftState(null);
      } catch (err) {
        const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
        setActionBanner({ kind: 'api-error', code });
      }
      return;
    }

    if (primaryButton === 'SUBMIT') {
      const check = canTransition(ruleTicket, ruleActor, 'APPROVAL');
      if (!check.ok) {
        if (check.reason === 'MISSING_FIELDS') {
          setActionBanner({ kind: 'missing-fields', fields: missingNow });
          return;
        }
        if (check.reason === 'MISSING_SIGNATURES') {
          const missing = missingSignatures(ruleTicket, 'APPROVAL');
          setActionBanner({ kind: 'missing-signatures', missing });
          requestAnimationFrame(() => {
            actionBannerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          });
          return;
        }
        setActionBanner({ kind: 'api-error', code: check.reason });
        return;
      }

      try {
        const updated = await transitionMutation.mutateAsync({
          id: ticket.id,
          input: { to: 'APPROVAL' },
        });
        notifyDemoAction({
          kind: 'SUBMITTED',
          ticket_id: updated.id,
          ticket_no: updated.ticket_no,
          station_id: updated.station_id,
        });
        notifications.show({
          message: t('ktv:detail.submittedNotice'),
          color: 'green',
        });
      } catch (err) {
        if (err instanceof ApiRequestError) {
          if (err.code === 'MISSING_SIGNATURES') {
            const missing = missingSignatures(ruleTicket, 'APPROVAL');
            setActionBanner({ kind: 'missing-signatures', missing });
            return;
          }
          if (err.code === 'MISSING_FIELDS') {
            setActionBanner({ kind: 'missing-fields', fields: missingNow });
            return;
          }
          setActionBanner({ kind: 'api-error', code: err.code });
        } else {
          setActionBanner({ kind: 'api-error', code: 'UNKNOWN' });
        }
      }
      return;
    }

    try {
      await transitionMutation.mutateAsync({
        id: ticket.id,
        input: { to: targetStatus },
      });
    } catch (err) {
      const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
      setActionBanner({ kind: 'api-error', code });
    }
  };

  const isMutatingPrimary = updateTicketMutation.isPending || transitionMutation.isPending;
  const rejectionInfo = ticket.status === 'REJECTED' ? getLatestRejectionNote(ticket) : null;
  const showTmsClosedBanner =
    ticket.tms_closed_at !== null && CALL_BRANCH_STATUSES.has(ticket.status);
  const dash = t('ticket:emptyValue');

  const inputStyles = {
    input: {
      fontSize: tokens.typography['body-lg'].fontSize,
    },
    label: {
      fontSize: tokens.typography['label-md'].fontSize,
      fontWeight: tokens.typography['label-md'].fontWeight,
      color: tokens.colors.text,
      marginBottom: tokens.spacing.xs,
    },
    error: {
      color: tokens.colors.danger,
      fontSize: tokens.typography['body-sm'].fontSize,
    },
  };

  return (
    <Stack
      gap="md"
      style={{
        paddingBottom: primaryButton
          ? `calc(${tokens.components['button-ktv-primary'].height} + ${tokens.spacing['2xl']} + ${tokens.spacing.lg})`
          : tokens.spacing.lg,
      }}
    >
      <Button
        component={Link}
        to="/viec-cua-toi"
        variant="subtle"
        size="sm"
        className="vpm-touch-control"
        leftSection={<IconArrowLeft size={18} aria-hidden="true" />}
        style={{ alignSelf: 'flex-start' }}
      >
        {t('ktv:detail.backToList')}
      </Button>

      <Card
        style={{
          backgroundColor: tokens.colors.surface,
          borderColor: tokens.colors.border,
        }}
      >
        <Stack gap="sm">
          <Group justify="space-between" align="center" wrap="wrap" gap="xs">
            <Title
              order={1}
              style={{
                fontSize: tokens.typography['headline-md'].fontSize,
                lineHeight: tokens.typography['headline-md'].lineHeight,
                fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                color: tokens.colors.text,
              }}
            >
              {ticket.ticket_no}
            </Title>
            <Group gap="xs" wrap="wrap" data-testid="ktv-detail-status">
              <StatusBadge status={ticket.status} />
              <OvertimeBadge is_overtime={ticket.is_overtime} />
            </Group>
          </Group>

          <Text
            style={{
              fontSize: tokens.typography['body-sm'].fontSize,
              color: tokens.colors.muted,
            }}
          >
            {[t(`ktv:detail.ticketType.${ticket.ticket_type}`), ticket.reference_no]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </Stack>
      </Card>

      {ticket.status === 'REJECTED' ? (
        <Alert
          role="alert"
          radius="md"
          icon={<IconAlertTriangle size={18} aria-hidden="true" />}
          title={t('ktv:detail.rejectedBannerTitle')}
          styles={{
            root: {
              backgroundColor: tokens.components['alert-danger'].backgroundColor,
              color: tokens.components['alert-danger'].textColor,
              padding: tokens.components['alert-danger'].padding,
            },
            title: { color: tokens.components['alert-danger'].textColor },
            message: { color: tokens.components['alert-danger'].textColor },
            icon: { color: tokens.components['alert-danger'].textColor },
          }}
        >
          <Stack gap="xs">
            <Text style={{ fontSize: tokens.typography['body-md'].fontSize }}>
              {rejectionInfo?.note || t('ktv:detail.rejectedDefaultReason')}
            </Text>
            {rejectionInfo ? (
              <Text
                style={{
                  fontSize: tokens.typography['body-sm'].fontSize,
                  fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                }}
              >
                {[rejectionInfo.userName, formatVnDateTime(rejectionInfo.at)]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            ) : null}
          </Stack>
        </Alert>
      ) : null}

      {showTmsClosedBanner ? (
        <Alert
          radius="md"
          icon={<IconPhoneCall size={18} aria-hidden="true" />}
          styles={{
            root: {
              backgroundColor: tokens.components['alert-warning'].backgroundColor,
              color: tokens.components['alert-warning'].textColor,
              padding: tokens.components['alert-warning'].padding,
            },
            message: { color: tokens.components['alert-warning'].textColor },
            icon: { color: tokens.components['alert-warning'].textColor },
          }}
        >
          {t('ktv:detail.tmsClosedBanner', {
            time: formatVnDateTime(ticket.tms_closed_at) ?? dash,
          })}
        </Alert>
      ) : null}

      {actionBanner ? (
        <Alert
          ref={actionBannerRef}
          role="alert"
          radius="md"
          icon={<IconAlertTriangle size={18} aria-hidden="true" />}
          title={
            actionBanner.kind === 'missing-fields'
              ? t('ktv:detail.missingFieldsTitle')
              : actionBanner.kind === 'missing-signatures'
                ? t('ktv:detail.missingSignaturesTitle')
                : undefined
          }
          styles={{
            root: {
              backgroundColor: tokens.components['alert-danger'].backgroundColor,
              color: tokens.components['alert-danger'].textColor,
              padding: tokens.components['alert-danger'].padding,
            },
            title: { color: tokens.components['alert-danger'].textColor },
            message: { color: tokens.components['alert-danger'].textColor },
            icon: { color: tokens.components['alert-danger'].textColor },
          }}
        >
          {actionBanner.kind === 'missing-fields' ? (
            <Text style={{ fontSize: tokens.typography['body-md'].fontSize }}>
              {t('ktv:detail.missingFieldsList', {
                fields: actionBanner.fields.map((f) => t(`ticket:fields.${f}`)).join(', '),
              })}
            </Text>
          ) : actionBanner.kind === 'missing-signatures' ? (
            <Stack gap="sm">
              <Text style={{ fontSize: tokens.typography['body-md'].fontSize }}>
                {t('ktv:detail.missingSignaturesList', {
                  items: actionBanner.missing
                    .map((m) => t(`ktv:signatures.missingLabels.${m}`))
                    .join(', '),
                })}
              </Text>
              {canSignField ? (
                <Button
                  type="button"
                  size="sm"
                  className="vpm-touch-control"
                  leftSection={<IconPencil size={16} aria-hidden="true" />}
                  style={{ alignSelf: 'flex-start' }}
                  onClick={openNextMissingSignOrScroll}
                >
                  {t('ktv:detail.goToSign')}
                </Button>
              ) : null}
            </Stack>
          ) : (
            <Text style={{ fontSize: tokens.typography['body-md'].fontSize }}>
              {t(`errors:${actionBanner.code}`, { defaultValue: t('errors:UNKNOWN') })}
            </Text>
          )}
        </Alert>
      ) : null}

      <Card
        style={{
          backgroundColor: tokens.colors.surface,
          borderColor: tokens.colors.border,
        }}
      >
        <Stack gap="sm">
          <Text
            fw={tokens.typography['title-md'].fontWeight}
            style={{ fontSize: tokens.typography['title-md'].fontSize, color: tokens.colors.text }}
          >
            {t('ktv:detail.jobInfoTitle')}
          </Text>

          <Stack gap="xs">
            <Stack gap={2}>
              <Text
                style={{
                  fontSize: tokens.typography['label-sm'].fontSize,
                  fontWeight: tokens.typography['label-sm'].fontWeight,
                  color: tokens.colors.muted,
                }}
              >
                {t('ticket:fields.branch_name')}
              </Text>
              <Text fw={tokens.typography['label-md'].fontWeight}>
                {`${ticket.customer_name} · ${ticket.branch_name}`}
              </Text>
              <Text
                style={{
                  fontSize: tokens.typography['body-sm'].fontSize,
                  color: tokens.colors.muted,
                }}
              >
                {ticket.branch_address}
              </Text>
            </Stack>

            <Divider color={tokens.colors.border} />

            <Stack gap={2}>
              <Text
                style={{
                  fontSize: tokens.typography['label-sm'].fontSize,
                  fontWeight: tokens.typography['label-sm'].fontWeight,
                  color: tokens.colors.muted,
                }}
              >
                {t('ktv:detail.equipment')}
              </Text>
              <Text
                style={{
                  fontFamily: tokens.typography['code-sm'].fontFamily,
                  fontSize: tokens.typography['body-md'].fontSize,
                }}
              >
                {[ticket.equipment_type, ticket.terminal_no, ticket.serial_no, ticket.tower]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </Stack>

            <Divider color={tokens.colors.border} />

            <Stack gap={2}>
              <Text
                style={{
                  fontSize: tokens.typography['label-sm'].fontSize,
                  fontWeight: tokens.typography['label-sm'].fontWeight,
                  color: tokens.colors.muted,
                }}
              >
                {t('ticket:fields.contact_name')}
              </Text>
              <Text>
                {[ticket.contact_name, ticket.contact_phone].filter(Boolean).join(' · ') || dash}
              </Text>
            </Stack>

            <Divider color={tokens.colors.border} />

            <Stack gap={2}>
              <Text
                style={{
                  fontSize: tokens.typography['label-sm'].fontSize,
                  fontWeight: tokens.typography['label-sm'].fontWeight,
                  color: tokens.colors.muted,
                }}
              >
                {t('ticket:fields.fault_description')}
              </Text>
              <Text>{ticket.fault_description}</Text>
            </Stack>

            <Divider color={tokens.colors.border} />

            <Group gap="lg" wrap="wrap">
              <Stack gap={2}>
                <Text
                  style={{
                    fontSize: tokens.typography['label-sm'].fontSize,
                    fontWeight: tokens.typography['label-sm'].fontWeight,
                    color: tokens.colors.muted,
                  }}
                >
                  {t('ticket:fields.call_in_time')}
                </Text>
                <Text
                  style={{
                    fontSize: tokens.typography['body-sm'].fontSize,
                    fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                  }}
                >
                  {formatVnDateTime(ticket.call_in_time) ?? dash}
                </Text>
              </Stack>

              <Stack gap={2}>
                <Text
                  style={{
                    fontSize: tokens.typography['label-sm'].fontSize,
                    fontWeight: tokens.typography['label-sm'].fontWeight,
                    color: tokens.colors.muted,
                  }}
                >
                  {t('ticket:fields.slm_appointment_time')}
                </Text>
                <Text
                  style={{
                    fontSize: tokens.typography['body-sm'].fontSize,
                    fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                  }}
                >
                  {formatVnDateTime(ticket.slm_appointment_time) ?? dash}
                </Text>
              </Stack>

              <Stack gap={2}>
                <Text
                  style={{
                    fontSize: tokens.typography['label-sm'].fontSize,
                    fontWeight: tokens.typography['label-sm'].fontWeight,
                    color: tokens.colors.muted,
                  }}
                >
                  {t('ticket:fields.due_at')}
                </Text>
                <Text
                  style={{
                    fontSize: tokens.typography['body-sm'].fontSize,
                    fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                  }}
                >
                  {formatVnDateTime(ticket.due_at) ?? dash}
                </Text>
              </Stack>
            </Group>
          </Stack>
        </Stack>
      </Card>

      {showProcessingSections ? (
        <>
          <ProcessForm
            values={formValues}
            readOnly={!isEditingStatus}
            fieldErrors={fieldErrors}
            firstInputRef={firstInputRef}
            onChange={handleFormChange}
          />

          <PartsEditor ticketId={ticket.id} parts={ticket.parts} editable={isEditingStatus} />

          <PhotoPicker ticketId={ticket.id} files={ticket.files} editable={isEditingStatus} />
        </>
      ) : null}

      {showSignSection ? (
        <SignStatusList
          signatureStage={ticket.signature_stage}
          signs={ticket.signs}
          canSignField={canSignField}
          onSign={canSignField ? openSignModal : undefined}
        />
      ) : null}

      {secondaryButtons.length > 0 ? (
        <Card
          data-testid="ktv-secondary-actions"
          style={{
            backgroundColor: tokens.colors.surface,
            borderColor: tokens.colors.border,
          }}
        >
          <Stack gap="sm">
            <Text
              fw={tokens.typography['title-md'].fontWeight}
              style={{
                fontSize: tokens.typography['title-md'].fontSize,
                color: tokens.colors.text,
              }}
            >
              {t('ktv:detail.moreActionsTitle')}
            </Text>
            <Group gap="sm" wrap="wrap">
              {secondaryButtons.map((btn) => (
                <Button
                  key={btn}
                  type="button"
                  variant="outline"
                  className="vpm-touch-control"
                  onClick={() => handleSecondaryClick(btn)}
                >
                  {t(`ticket:buttons.${btn}`)}
                </Button>
              ))}
            </Group>
          </Stack>
        </Card>
      ) : null}

      <Card
        style={{
          backgroundColor: tokens.colors.surface,
          borderColor: tokens.colors.border,
        }}
      >
        <Stack gap="sm">
          <Text
            fw={tokens.typography['title-md'].fontWeight}
            style={{ fontSize: tokens.typography['title-md'].fontSize, color: tokens.colors.text }}
          >
            {t('ktv:detail.historyTitle')}
          </Text>
          <TicketHistory history={ticket.history} />
        </Stack>
      </Card>

      <Card
        data-testid="ktv-detail-end"
        style={{
          backgroundColor: tokens.colors.surface,
          borderColor: tokens.colors.border,
        }}
      >
        <Stack gap="sm">
          <Text
            fw={tokens.typography['title-md'].fontWeight}
            style={{ fontSize: tokens.typography['title-md'].fontSize, color: tokens.colors.text }}
          >
            {t('ktv:detail.logsTitle')}
          </Text>
          <TicketLogs
            steps={ticket.steps}
            log={ticket.log}
            appointments={ticket.appointments}
            notes={ticket.notes}
          />
        </Stack>
      </Card>

      {primaryButton ? (
        <SubmitBar
          label={t(`ticket:buttons.${primaryButton}`)}
          loading={isMutatingPrimary}
          onClick={() => {
            void handlePrimaryAction();
          }}
        />
      ) : null}

      <Modal
        opened={signModalOpen}
        onClose={closeSignModal}
        fullScreen
        radius={0}
        title={
          signModalSigner === 'CUSTOMER'
            ? t('ktv:signatures.modalTitleCustomer')
            : t('ktv:signatures.modalTitleEng')
        }
        closeButtonProps={{
          'aria-label': t('common:close'),
          className: 'vpm-touch-control',
        }}
      >
        <Box mx="auto" w="100%" style={{ maxWidth: tokens.spacing['ktv-column'] }}>
          <Stack gap="md">
            {signModalError ? (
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
                {signModalError}
              </Alert>
            ) : null}

            {signModalSigner === 'CUSTOMER' ? (
              <Stack gap="sm">
                <TextInput
                  label={t('ktv:signatures.signerNameLabel')}
                  placeholder={t('ktv:signatures.signerNamePlaceholder')}
                  value={signerName}
                  error={signerFieldErrors.name}
                  withAsterisk
                  classNames={{ input: 'vpm-touch-input' }}
                  styles={inputStyles}
                  onChange={(event) => {
                    setSignerName(event.currentTarget.value);
                    if (event.currentTarget.value.trim()) {
                      setSignerFieldErrors((prev) => ({ ...prev, name: undefined }));
                    }
                  }}
                />
                <TextInput
                  label={t('ktv:signatures.signerPositionLabel')}
                  placeholder={t('ktv:signatures.signerPositionPlaceholder')}
                  value={signerPosition}
                  error={signerFieldErrors.position}
                  withAsterisk
                  classNames={{ input: 'vpm-touch-input' }}
                  styles={inputStyles}
                  onChange={(event) => {
                    setSignerPosition(event.currentTarget.value);
                    if (event.currentTarget.value.trim()) {
                      setSignerFieldErrors((prev) => ({ ...prev, position: undefined }));
                    }
                  }}
                />
                <TextInput
                  label={t('ktv:signatures.signerPhoneLabel')}
                  placeholder={t('ktv:signatures.signerPhonePlaceholder')}
                  value={signerPhone}
                  error={signerFieldErrors.phone}
                  classNames={{ input: 'vpm-touch-input' }}
                  styles={inputStyles}
                  onChange={(event) => {
                    setSignerPhone(event.currentTarget.value);
                    setSignerFieldErrors((prev) => ({ ...prev, phone: undefined }));
                  }}
                />
              </Stack>
            ) : null}

            <SignaturePad
              key={`${signModalSigner}-${String(signModalOpen)}`}
              submitting={signFieldMutation.isPending}
              onDone={handleSignDone}
              onCancel={closeSignModal}
            />
          </Stack>
        </Box>
      </Modal>
    </Stack>
  );
}
