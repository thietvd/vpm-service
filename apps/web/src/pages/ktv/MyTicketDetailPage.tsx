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
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconInfoCircle,
  IconPencil,
  IconPhoneCall,
} from '@tabler/icons-react';
import {
  ApiRequestError,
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
  PROCESS_FIELDS,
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

const PROCESS_FIELD_SET: ReadonlySet<string> = new Set(PROCESS_FIELDS);
const MISSING_SIGNATURE_SET: ReadonlySet<string> = new Set([
  'FIELD_ENG',
  'FIELD_CUSTOMER',
  'APPROVAL_CUSTOMER',
]);

type ActionBanner =
  | { kind: 'missing-fields'; fields: ProcessField[] }
  | { kind: 'missing-signatures'; missing: MissingSignature[] }
  | { kind: 'api-error'; code: string };

function isTemporaryReloadError(error: Error): boolean {
  if (error instanceof ApiRequestError) {
    return error.status === 408 || (error.status >= 500 && error.status < 600);
  }
  return error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError';
}

function extractMissingFields(err: ApiRequestError, fallback: ProcessField[]): ProcessField[] {
  const raw = err.details?.['fields'];
  if (Array.isArray(raw)) {
    const parsed = raw.filter(
      (v): v is ProcessField => typeof v === 'string' && PROCESS_FIELD_SET.has(v),
    );
    if (parsed.length > 0) {
      return parsed;
    }
  }
  return fallback;
}

function extractMissingSignatures(
  err: ApiRequestError,
  fallback: MissingSignature[],
): MissingSignature[] {
  const raw = err.details?.['missing'];
  if (Array.isArray(raw)) {
    const parsed = raw.filter(
      (v): v is MissingSignature => typeof v === 'string' && MISSING_SIGNATURE_SET.has(v),
    );
    if (parsed.length > 0) {
      return parsed;
    }
  }
  return fallback;
}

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
  const [visibleTicketId, setVisibleTicketId] = useState<number | null>(null);
  const updateTicketMutation = useUpdateTicket();
  const transitionMutation = useTransitionTicket();
  const signFieldMutation = useSignField();

  const firstInputRef = useRef<HTMLTextAreaElement | null>(null);
  const actionBannerRef = useRef<HTMLDivElement | null>(null);
  const primaryLockRef = useRef(false);
  const signIdemRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const [draftState, setDraftState] = useState<{
    ticketId: number;
    status: TicketStatus;
    values: ProcessFormValues;
  } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ProcessField, string>>>({});
  const [actionBanner, setActionBanner] = useState<ActionBanner | null>(null);
  const [isPrimarySaving, setIsPrimarySaving] = useState(false);

  const [signModalOpen, setSignModalOpen] = useState(false);
  const [signModalSigner, setSignModalSigner] = useState<'ENG' | 'CUSTOMER'>('ENG');
  const [signerName, setSignerName] = useState('');
  const [signerPosition, setSignerPosition] = useState('');
  const [signerPhone, setSignerPhone] = useState('');
  const [signerFieldErrors, setSignerFieldErrors] = useState<{
    name?: string;
    position?: string;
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

  const showActionBanner = (banner: ActionBanner) => {
    setActionBanner(banner);
    requestAnimationFrame(() => {
      actionBannerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };

  const handleFormChange = (next: ProcessFormValues) => {
    if (!ticket || isPrimarySaving) {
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

  // Lỗi tạm thời chỉ giữ biểu mẫu đang hiện. Sau 403/404, thử lại gặp 503 vẫn phải ẩn.
  const keepForm = isError && visibleTicketId === ticketId && isTemporaryReloadError(error);
  const nextVisibleId = ticket && (!isError || keepForm) ? ticketId : null;
  if (nextVisibleId !== visibleTicketId) {
    setVisibleTicketId(nextVisibleId);
  }
  if (!ticket || nextVisibleId === null) {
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

  const canEditProcess = availableButtons.includes('COMPLETE') || availableButtons.includes('EDIT');
  const canEditParts = availableButtons.includes('ADD_PART') || availableButtons.includes('EDIT');
  const canEditPhotos = availableButtons.includes('TAKE_PHOTO');
  const canSignField = availableButtons.includes('SIGN') || availableButtons.includes('RESIGN');
  const showTmsClosedBanner = availableButtons.includes('CALL_BRANCH');

  // Mỗi thao tác chỉ hiện một lần: ADD_PART ở PartsEditor, TAKE_PHOTO ở PhotoPicker, SIGN/RESIGN ở SignStatusList
  const secondaryButtons = availableButtons.filter(
    (b) =>
      b !== primaryButton &&
      b !== 'ADD_PART' &&
      b !== 'TAKE_PHOTO' &&
      b !== 'SIGN' &&
      b !== 'RESIGN',
  );

  const hasExistingProcessData =
    ticket.problem_description !== null ||
    ticket.service_details !== null ||
    ticket.fault_cause !== null ||
    ticket.solution_status !== null ||
    ticket.parts.length > 0 ||
    ticket.files.length > 0 ||
    ticket.completion_time !== null;
  const showProcessingSections =
    canEditProcess || canEditParts || canEditPhotos || hasExistingProcessData;

  const showSignSection =
    canSignField ||
    ticket.signs.length > 0 ||
    ticket.completion_time !== null ||
    ticket.submitted_at !== null ||
    ticket.approved_at !== null;

  const openSignModal = (signerType: 'ENG' | 'CUSTOMER') => {
    setSignModalError(null);
    setSignerFieldErrors({});
    signIdemRef.current = null;
    if (signerType === 'CUSTOMER') {
      const existingCustomerSign = ticket.signs.find(
        (s) => s.stage === 'SOLVED' && s.signer_type === 'CUSTOMER' && s.invalidated_at === null,
      );
      // Chưa có chữ ký cán bộ: điền sẵn người liên hệ của ticket (thường là người ký tại chi nhánh).
      setSignerName(existingCustomerSign?.signer_name ?? ticket.contact_name ?? '');
      setSignerPosition(existingCustomerSign?.signer_position ?? '');
      setSignerPhone(
        existingCustomerSign?.signer_phone ??
          ticket.contact_phone ??
          t('demo:phone', { defaultValue: '' }),
      );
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

  const openMissingSignFrom = (missing: readonly MissingSignature[]) => {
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
      const nextErrors: { name?: string; position?: string } = {};
      const trimmedName = signerName.trim();
      const trimmedPosition = signerPosition.trim();
      const trimmedPhone = signerPhone.trim();

      if (!trimmedName) {
        nextErrors.name = t('ktv:signatures.signerNameRequired');
      }
      if (!trimmedPosition) {
        nextErrors.position = t('ktv:signatures.signerPositionRequired');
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
    if (isPrimarySaving) {
      return;
    }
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
    }
  };

  const applyMissingFieldsError = (fields: ProcessField[]) => {
    const nextErrors: Partial<Record<ProcessField, string>> = {};
    for (const field of fields) {
      nextErrors[field] = t('ktv:process.requiredError');
    }
    setFieldErrors(nextErrors);
    showActionBanner({ kind: 'missing-fields', fields });
  };

  const handlePrimaryAction = async () => {
    if (!primaryButton || primaryLockRef.current) {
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
        applyMissingFieldsError(missing);
        return;
      }

      // Giữ bản nháp rõ ràng khi tải lại chi tiết nếu gặp lỗi 422 từ API
      setDraftState({ ticketId: ticket.id, status: ticket.status, values: formValues });
      primaryLockRef.current = true;
      setIsPrimarySaving(true);
      try {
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
          if (err instanceof ApiRequestError && err.code === 'MISSING_FIELDS') {
            applyMissingFieldsError(extractMissingFields(err, missingNow));
            void refetch();
            return;
          }
          const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
          showActionBanner({ kind: 'api-error', code });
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
          if (err instanceof ApiRequestError && err.code === 'MISSING_FIELDS') {
            applyMissingFieldsError(extractMissingFields(err, missingNow));
            void refetch();
            return;
          }
          const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
          showActionBanner({ kind: 'api-error', code });
        }
      } finally {
        primaryLockRef.current = false;
        setIsPrimarySaving(false);
      }
      return;
    }

    if (primaryButton === 'SUBMIT') {
      const check = canTransition(ruleTicket, ruleActor, 'APPROVAL');
      if (!check.ok) {
        if (check.reason === 'MISSING_FIELDS') {
          applyMissingFieldsError(missingNow);
          return;
        }
        if (check.reason === 'MISSING_SIGNATURES') {
          const missing = missingSignatures(ruleTicket, 'APPROVAL');
          showActionBanner({ kind: 'missing-signatures', missing });
          return;
        }
        showActionBanner({ kind: 'api-error', code: check.reason });
        return;
      }

      primaryLockRef.current = true;
      setIsPrimarySaving(true);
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
            const missing = extractMissingSignatures(
              err,
              missingSignatures(ruleTicket, 'APPROVAL'),
            );
            showActionBanner({ kind: 'missing-signatures', missing });
            void refetch();
            return;
          }
          if (err.code === 'MISSING_FIELDS') {
            applyMissingFieldsError(extractMissingFields(err, missingNow));
            void refetch();
            return;
          }
          showActionBanner({ kind: 'api-error', code: err.code });
        } else {
          showActionBanner({ kind: 'api-error', code: 'UNKNOWN' });
        }
      } finally {
        primaryLockRef.current = false;
        setIsPrimarySaving(false);
      }
      return;
    }

    primaryLockRef.current = true;
    setIsPrimarySaving(true);
    try {
      await transitionMutation.mutateAsync({
        id: ticket.id,
        input: { to: targetStatus },
      });
    } catch (err) {
      const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
      showActionBanner({ kind: 'api-error', code });
    } finally {
      primaryLockRef.current = false;
      setIsPrimarySaving(false);
    }
  };

  const isMutatingPrimary =
    isPrimarySaving || updateTicketMutation.isPending || transitionMutation.isPending;
  const rejectionInfo = ticket.status === 'REJECTED' ? getLatestRejectionNote(ticket) : null;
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

      {isError ? (
        <ErrorState
          error={error}
          onRetry={() => {
            void refetch();
          }}
        />
      ) : null}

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

      {ticket.status === 'APPROVAL' ? (
        <Alert
          data-testid="ktv-approval-readonly-notice"
          radius="md"
          icon={<IconInfoCircle size={18} aria-hidden="true" />}
          styles={{
            root: {
              backgroundColor: tokens.components['alert-info'].backgroundColor,
              color: tokens.components['alert-info'].textColor,
              padding: tokens.components['alert-info'].padding,
            },
            message: { color: tokens.components['alert-info'].textColor },
            icon: { color: tokens.components['alert-info'].textColor },
          }}
        >
          <Text style={{ fontSize: tokens.typography['body-md'].fontSize }}>
            {ticket.signature_stage === 'BEFORE_SUBMIT'
              ? t('ktv:detail.approvalReadOnlyBeforeSubmit')
              : t('ktv:detail.approvalReadOnlyBankSign')}
          </Text>
        </Alert>
      ) : null}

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
              {actionBanner.fields.length > 0
                ? t('ktv:detail.missingFieldsList', {
                    fields: actionBanner.fields.map((f) => t(`ticket:fields.${f}`)).join(', '),
                  })
                : t('errors:MISSING_FIELDS')}
            </Text>
          ) : actionBanner.kind === 'missing-signatures' ? (
            <Stack gap="sm">
              <Text style={{ fontSize: tokens.typography['body-md'].fontSize }}>
                {actionBanner.missing.length > 0
                  ? t('ktv:detail.missingSignaturesList', {
                      items: actionBanner.missing
                        .map((m) => t(`ktv:signatures.missingLabels.${m}`))
                        .join(', '),
                    })
                  : t('errors:MISSING_SIGNATURES')}
              </Text>
              {canSignField ? (
                <Button
                  type="button"
                  size="sm"
                  className="vpm-touch-control"
                  leftSection={<IconPencil size={16} aria-hidden="true" />}
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => openMissingSignFrom(actionBanner.missing)}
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
            readOnly={!canEditProcess}
            disabled={isMutatingPrimary}
            fieldErrors={fieldErrors}
            firstInputRef={firstInputRef}
            onChange={handleFormChange}
          />

          <PartsEditor
            ticketId={ticket.id}
            parts={ticket.parts}
            editable={canEditParts}
            disabled={isMutatingPrimary}
          />

          <PhotoPicker
            ticketId={ticket.id}
            files={ticket.files}
            editable={canEditPhotos}
            disabled={isMutatingPrimary}
          />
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
                  disabled={isMutatingPrimary}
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
          disabled={isMutatingPrimary}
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
                  disabled={signFieldMutation.isPending}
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
                  disabled={signFieldMutation.isPending}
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
                  disabled={signFieldMutation.isPending}
                  classNames={{ input: 'vpm-touch-input' }}
                  styles={inputStyles}
                  onChange={(event) => {
                    setSignerPhone(event.currentTarget.value);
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
