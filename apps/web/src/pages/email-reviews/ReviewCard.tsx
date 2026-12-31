import { Box, Button, Card, Divider, Group, Stack, Text, Textarea } from '@mantine/core';
import {
  IconAlertTriangle,
  IconCheck,
  IconChecks,
  IconEye,
  IconEyeOff,
  IconX,
} from '@tabler/icons-react';
import {
  REQUIRED_REVIEW_FIELDS,
  REVIEW_FIELDS,
  type EmailReviewItemDto,
  type ReviewField,
  type ReviewStatus,
} from '@vpm/shared';
import type { TFunction } from 'i18next';
import { useInsertionEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { translateApiError } from '../../i18n/api-error';
import {
  isReviewViewCurrent,
  useEmailReviewWrite,
  useReviewForbidden,
  type EmailReviewHandle,
} from '../../queries/email-reviews';
import { currentMarkSeq, isMailHiddenSince } from '../../queries/mail-marks';
import { mailboxKeys } from '../../queries/mailbox';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { EmailSourcePanel } from '../mailbox/EmailSourcePanel';
import { codeLabel } from '../mailbox/mailbox-format';
import { useKeepDenial } from '../users/useDeniedQuery';
import { formatUserDateTime } from '../users/user-helpers';
import type { ReviewDraft } from './review-draft';
import type { ReviewProblem } from './review-state';

export type { ReviewProblem };

export interface ReviewCardProps {
  item: EmailReviewItemDto;
  view: number;
  status: ReviewStatus;
  draft: ReviewDraft;
  hasDraft: boolean;
  isSaving: boolean;
  problem: ReviewProblem;
  missingFields: readonly ReviewField[];
  isSourceOpen: boolean;
  isReadingWithheld: boolean;
  cardRef: (el: HTMLDivElement | null) => void;
  onToggleSource: (emailId: number) => void;
  onChangeField: (item: EmailReviewItemDto, field: ReviewField, value: boolean) => void;
  onChangeNote: (item: EmailReviewItemDto, note: string) => void;
  onMarkAllCorrect: (item: EmailReviewItemDto) => void;
  onSave: (
    item: EmailReviewItemDto,
    handle: EmailReviewHandle,
    focusMissing: (field: ReviewField) => void,
  ) => void;
  onLoadLatest: (emailId: number) => void;
  /** Danh sách mới nhất còn thư này. Đọc ngay trước khi gửi, vì `isReadingWithheld` chỉ đổi ở lần dựng sau. */
  isKnownNow?: () => boolean;
}

const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };
const REQUIRED_SET = new Set<ReviewField>(REQUIRED_REVIEW_FIELDS);
const TEXT_WRAP = { overflowWrap: 'anywhere' as const, whiteSpace: 'pre-wrap' as const };

function readingFieldValue(t: TFunction, item: EmailReviewItemDto, field: ReviewField): string {
  const dash = t('mailbox:emptyValue');
  const { reading } = item;
  switch (field) {
    case 'reference_no':
      return reading.reference_no ?? dash;
    case 'equipment': {
      const eq = reading.equipment;
      if (eq === null) {
        return dash;
      }
      const code = eq.terminal_no ? `${eq.terminal_no} · ${eq.serial_no}` : eq.serial_no;
      return `${code} (${eq.station.name})`;
    }
    case 'fault_start_time':
      return formatUserDateTime(reading.fault_start_time, dash);
    case 'fault_description':
      return reading.fault_description || dash;
    case 'tower': {
      const label = codeLabel(t, 'towers', reading.tower);
      return reading.tower_inferred
        ? t('mailbox:detail.parsed.towerInferred', { tower: label })
        : label;
    }
    case 'contact': {
      const { contact } = reading;
      if (contact === null) {
        return dash;
      }
      const source = t(`mailbox:reviews.contactSource.${contact.source}`);
      return `${contact.name} — ${contact.phone} (${source})`;
    }
    case 'lifecycle':
      return reading.lifecycle === null ? dash : codeLabel(t, 'lifecycles', reading.lifecycle);
  }
}

export function ReviewCard({
  item,
  view,
  status,
  draft,
  hasDraft,
  isSaving,
  problem,
  missingFields,
  isSourceOpen,
  isReadingWithheld,
  cardRef,
  onToggleSource,
  onChangeField,
  onChangeNote,
  onMarkAllCorrect,
  onSave,
  onLoadLatest,
  isKnownNow = () => true,
}: ReviewCardProps) {
  const { t } = useTranslation(['mailbox', 'common', 'errors']);
  const { me } = useSession();
  const userId = me?.id ?? null;
  const [openSeq] = useState(currentMarkSeq);
  const isWithheldRef = useRef(isReadingWithheld);
  useInsertionEffect(() => {
    isWithheldRef.current = isReadingWithheld;
  }, [isReadingWithheld]);
  const write = useEmailReviewWrite(item.email.id, view, openSeq);
  const onForbidden = useReviewForbidden(userId);
  // Thẻ bị che thì khung thư gốc bị gỡ, còn việc thư gốc từng bị từ chối thì phải nhớ tới khi hết che.
  useKeepDenial(isSourceOpen ? mailboxKeys.source(userId, item.email.id) : null);
  const radioRefs = useRef<
    Partial<Record<ReviewField, { yes: HTMLButtonElement | null; no: HTMLButtonElement | null }>>
  >({});

  const dash = t('mailbox:emptyValue');
  const isConflict = problem === 'STALE_VERSION';
  const isWriting = isSaving;
  const isInputsLocked = isWriting || isConflict;
  const isSaveDisabled = isWriting || isConflict || (status === 'DONE' && !hasDraft);
  const missingSet = new Set<ReviewField>(missingFields);
  const genericError =
    problem !== null && problem !== 'STALE_VERSION' && 'error' in problem ? problem.error : null;

  const focusMissing = (field: ReviewField) => {
    radioRefs.current[field]?.yes?.focus();
  };

  const handleRadioKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    field: ReviewField,
    current: boolean | null,
  ) => {
    if (isInputsLocked) {
      return;
    }
    if (
      event.key === 'ArrowRight' ||
      event.key === 'ArrowDown' ||
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowUp'
    ) {
      event.preventDefault();
      const next = current === true ? false : true;
      onChangeField(item, field, next);
      const target = next ? radioRefs.current[field]?.yes : radioRefs.current[field]?.no;
      target?.focus();
    }
  };

  return (
    <Card
      ref={cardRef}
      tabIndex={-1}
      withBorder
      data-testid={`review-card-${item.email.id}`}
      style={{
        backgroundColor: tokens.colors.surface,
        borderColor: isConflict ? tokens.colors.warning : tokens.colors.border,
      }}
    >
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
          <Stack gap={2} style={{ flex: '1 1 220px', minWidth: 0 }}>
            <Text fw={600} size="md" style={{ overflowWrap: 'anywhere' }}>
              {isReadingWithheld
                ? t('mailbox:reviews.card.withheldTitle')
                : item.email.subject || t('mailbox:noSubject')}
            </Text>
            {!isReadingWithheld ? (
              <Text size="xs" c={tokens.colors.muted}>
                {t('mailbox:reviews.card.receivedAt', {
                  time: formatUserDateTime(item.email.received_at, dash),
                })}
              </Text>
            ) : null}
            {!isReadingWithheld && item.review !== null && !item.review.stale ? (
              <Text size="xs" c={tokens.colors.muted} data-testid={`review-meta-${item.email.id}`}>
                {t('mailbox:reviews.card.reviewedBy', {
                  name: item.review.reviewed_by?.full_name ?? t('mailbox:unknown'),
                  time: formatUserDateTime(item.review.reviewed_at, dash),
                })}
              </Text>
            ) : null}
          </Stack>
          {!isReadingWithheld ? (
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              aria-expanded={isSourceOpen}
              leftSection={
                isSourceOpen ? (
                  <IconEyeOff size={16} aria-hidden="true" />
                ) : (
                  <IconEye size={16} aria-hidden="true" />
                )
              }
              onClick={() => onToggleSource(item.email.id)}
            >
              {t(`mailbox:detail.source.${isSourceOpen ? 'hide' : 'show'}`)}
            </Button>
          ) : null}
        </Group>

        {isReadingWithheld ? (
          <AdminAlert variant="warning" role="status">
            {t('mailbox:reviews.card.withheldNotice')}
          </AdminAlert>
        ) : null}

        {!isReadingWithheld && item.review?.stale ? (
          <AdminAlert variant="warning" role="status">
            {t('mailbox:reviews.card.staleNotice')}
          </AdminAlert>
        ) : null}

        {isSourceOpen && !isReadingWithheld ? (
          <Box
            p="sm"
            style={{
              backgroundColor: tokens.colors.background,
              borderRadius: tokens.rounded.sm,
              border: `1px solid ${tokens.colors.border}`,
            }}
          >
            <EmailSourcePanel
              onForbidden={onForbidden}
              emailId={item.email.id}
              isAllowedNow={() =>
                !isWithheldRef.current &&
                isKnownNow() &&
                isReviewViewCurrent(userId, view) &&
                !isMailHiddenSince(userId, write.scopeGenAtRender, item.email.id, openSeq)
              }
            />
          </Box>
        ) : null}

        <Stack gap="xs">
          {REVIEW_FIELDS.map((field) => {
            const label = t(`mailbox:reviews.fields.${field}`);
            const value = draft.correct[field];
            const isMissing = missingSet.has(field);
            const errorId = `review-${item.email.id}-${field}-error`;
            const isRequired = REQUIRED_SET.has(field);

            return (
              <Box
                key={field}
                py="xs"
                px="sm"
                data-testid={`review-field-${item.email.id}-${field}`}
                style={{
                  borderRadius: tokens.rounded.sm,
                  border: `1px solid ${isMissing ? tokens.colors.danger : tokens.colors.border}`,
                  backgroundColor: isMissing
                    ? tokens.colors['danger-soft']
                    : tokens.colors.background,
                }}
              >
                <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
                  <Stack gap={2} style={{ flex: '1 1 220px', minWidth: 0 }}>
                    <Text size="xs" fw={600} c={tokens.colors.muted}>
                      {label}
                      {isRequired ? ` * (${t('mailbox:reviews.summary.required')})` : ''}
                    </Text>
                    <Text size="sm" style={TEXT_WRAP}>
                      {isReadingWithheld ? dash : readingFieldValue(t, item, field)}
                    </Text>
                    {isMissing ? (
                      <Group gap={4} wrap="nowrap" id={errorId}>
                        <IconAlertTriangle
                          size={14}
                          aria-hidden="true"
                          style={{ color: tokens.colors.danger, flexShrink: 0 }}
                        />
                        <Text size="xs" c={tokens.colors.danger} fw={500}>
                          {t('mailbox:reviews.card.missingField')}
                        </Text>
                      </Group>
                    ) : null}
                  </Stack>

                  <Group
                    gap="xs"
                    wrap="nowrap"
                    role="radiogroup"
                    aria-label={t('mailbox:reviews.card.answerGroupLabel', { field: label })}
                    aria-invalid={isMissing || undefined}
                    aria-describedby={isMissing ? errorId : undefined}
                    onKeyDown={(event) => handleRadioKeyDown(event, field, value)}
                  >
                    <Button
                      ref={(el) => {
                        radioRefs.current[field] = {
                          yes: el,
                          no: radioRefs.current[field]?.no ?? null,
                        };
                      }}
                      type="button"
                      role="radio"
                      aria-checked={value === true}
                      tabIndex={value === false ? -1 : 0}
                      variant={value === true ? 'filled' : 'default'}
                      color={value === true ? 'green' : undefined}
                      className="vpm-touch-control"
                      disabled={isInputsLocked}
                      leftSection={<IconCheck size={16} aria-hidden="true" />}
                      onClick={() => onChangeField(item, field, true)}
                    >
                      {t('mailbox:reviews.card.correct')}
                    </Button>
                    <Button
                      ref={(el) => {
                        radioRefs.current[field] = {
                          yes: radioRefs.current[field]?.yes ?? null,
                          no: el,
                        };
                      }}
                      type="button"
                      role="radio"
                      aria-checked={value === false}
                      tabIndex={value === false ? 0 : -1}
                      variant={value === false ? 'filled' : 'default'}
                      color={value === false ? 'red' : undefined}
                      className="vpm-touch-control"
                      disabled={isInputsLocked}
                      leftSection={<IconX size={16} aria-hidden="true" />}
                      onClick={() => onChangeField(item, field, false)}
                    >
                      {t('mailbox:reviews.card.wrong')}
                    </Button>
                  </Group>
                </Group>
              </Box>
            );
          })}
        </Stack>

        <Textarea
          label={t('mailbox:reviews.card.note')}
          placeholder={t('mailbox:reviews.card.notePlaceholder')}
          value={draft.note}
          maxLength={500}
          minRows={2}
          autosize
          disabled={isInputsLocked}
          classNames={{ input: 'vpm-touch-input' }}
          styles={INPUT_STYLES}
          onChange={(event) => onChangeNote(item, event.currentTarget.value)}
        />

        {isConflict ? (
          <AdminAlert
            variant="warning"
            action={
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                onClick={() => onLoadLatest(item.email.id)}
              >
                {t('mailbox:reviews.card.loadLatest')}
              </Button>
            }
          >
            {t('mailbox:reviews.card.conflict')}
          </AdminAlert>
        ) : null}

        {missingFields.length > 0 && !isConflict ? (
          <AdminAlert variant="danger">{t('mailbox:reviews.card.missingSummary')}</AdminAlert>
        ) : null}

        {genericError !== null ? (
          <AdminAlert variant="danger">{translateApiError(t, genericError)}</AdminAlert>
        ) : null}

        <Divider />

        <Group justify="space-between" wrap="wrap" gap="sm">
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            disabled={isInputsLocked}
            leftSection={<IconChecks size={16} aria-hidden="true" />}
            onClick={() => onMarkAllCorrect(item)}
          >
            {t('mailbox:reviews.card.markAllCorrect')}
          </Button>
          <Button
            type="button"
            className="vpm-touch-control"
            disabled={isSaveDisabled}
            loading={isWriting}
            onClick={() => onSave(item, write, focusMissing)}
          >
            {isWriting ? t('mailbox:reviews.card.saving') : t('mailbox:reviews.card.save')}
          </Button>
        </Group>
      </Stack>
    </Card>
  );
}
