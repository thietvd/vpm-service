import { Button, Group, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import { EMAIL_REPROCESS_MAX_DAYS, type ReprocessEmailsInput } from '@vpm/shared';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { translateApiError } from '../../i18n/api-error';
import { tokens } from '../../theme/tokens.gen';
import { formatDateOnly } from '../equipment/equipment-filters';
import type { LatestRecord } from '../users/useLatestRecord';
import { checkDayRange, type DayRange } from './template-form';

const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

/**
 * Nút xác nhận nằm đúng chỗ nút vừa bấm, nên bấm đúp ở bước chọn ngày sẽ lọt qua bước xác nhận.
 * Khóa nút một lúc, dài hơn khoảng bấm đúp mặc định của hệ điều hành (500 ms).
 */
export const CONFIRM_DELAY_MS = 600;

export interface ReprocessModalProps {
  isOff: boolean;
  isSubmitting: boolean;
  submitDisabled: boolean;
  /** Khác `null` khi phải đợi tải lại mẫu mới biết chế độ hiện hành. Chỉ để báo, trang tự khóa nút. */
  awaiting: { status: LatestRecord<unknown>['status']; reload: () => void } | null;
  error: unknown;
  /** Người dùng quay lại sửa ngày: lỗi của lần gửi trước không còn đúng. */
  onEdit: () => void;
  onClose: () => void;
  onSubmit: (input: ReprocessEmailsInput) => void;
}

export function ReprocessModal({
  isOff,
  isSubmitting,
  submitDisabled,
  awaiting,
  error,
  onEdit,
  onClose,
  onSubmit,
}: ReprocessModalProps) {
  const { t } = useTranslation(['mailbox', 'customers', 'errors']);
  const [range, setRange] = useState<DayRange>({ from: '', to: '' });
  const [fieldErrors, setFieldErrors] = useState<{ from?: string; to?: string }>({});
  /** Khác `null` là đang ở bước xác nhận. */
  const [confirming, setConfirming] = useState<ReprocessEmailsInput | null>(null);
  const [isArmed, setIsArmed] = useState(false);
  const isConfirming = confirming !== null;

  const fromRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const wasConfirmingRef = useRef(false);
  // Đổi bước thì phần đang giữ tiêu điểm biến mất, nên đưa tiêu điểm tới phần thay nó.
  useLayoutEffect(() => {
    if (isConfirming) {
      confirmRef.current?.focus();
    } else if (wasConfirmingRef.current) {
      fromRef.current?.focus();
    }
    wasConfirmingRef.current = isConfirming;
  }, [isConfirming]);
  useEffect(() => {
    if (!isConfirming) {
      return;
    }
    const timer = setTimeout(() => setIsArmed(true), CONFIRM_DELAY_MS);
    return () => clearTimeout(timer);
  }, [isConfirming]);

  const changeDay = (field: keyof DayRange, value: string) => {
    setRange((prev) => ({ ...prev, [field]: value }));
    // Lỗi của khoảng nằm ở ô "đến ngày", nên sửa ô nào cũng phải bỏ cả hai.
    setFieldErrors({});
  };

  const handleSubmit = () => {
    if (confirming !== null) {
      onSubmit(confirming);
      return;
    }
    const checked = checkDayRange(range);
    if (checked.ok) {
      setIsArmed(false);
      setConfirming(checked.input);
    } else {
      setFieldErrors(checked.errors);
    }
  };

  const errorText =
    error instanceof ApiRequestError && error.code === 'JOB_QUEUE_UNAVAILABLE'
      ? t('mailbox:templates.reprocess.queueUnavailable')
      : error === null
        ? null
        : translateApiError(t, error);

  const renderNotice = () => {
    if (awaiting !== null) {
      return awaiting.status === 'failed' ? (
        <AdminAlert
          variant="warning"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={awaiting.reload}
            >
              {t('customers:sync.reload')}
            </Button>
          }
        >
          {t('mailbox:templates.reprocess.checkFailed')}
        </AdminAlert>
      ) : (
        <AdminAlert variant="warning" role="status">
          {t('mailbox:templates.reprocess.checking')}
        </AdminAlert>
      );
    }
    // Máy chủ vừa báo mẫu đang tắt thì câu lỗi đã nói đủ.
    return isOff && error === null ? (
      <AdminAlert variant="warning">{t('mailbox:templates.reprocess.off')}</AdminAlert>
    ) : null;
  };

  const dayInput = (field: keyof DayRange) => {
    const errorKey = fieldErrors[field];
    return (
      <TextInput
        ref={field === 'from' ? fromRef : undefined}
        type="date"
        label={t(`mailbox:templates.reprocess.${field}`)}
        value={range[field]}
        disabled={isOff}
        error={errorKey === undefined ? null : t(errorKey, { days: EMAIL_REPROCESS_MAX_DAYS })}
        classNames={{ input: 'vpm-touch-input' }}
        styles={INPUT_STYLES}
        onChange={(event) => changeDay(field, event.currentTarget.value)}
      />
    );
  };

  return (
    <FormModalShell
      opened
      title={t('mailbox:templates.reprocess.title')}
      isSubmitting={isSubmitting}
      submitLabel={t(`mailbox:templates.reprocess.${isConfirming ? 'confirm' : 'submit'}`)}
      cancelLabel={t('customers:sync.cancel')}
      submitDisabled={submitDisabled || isOff || (isConfirming && !isArmed)}
      generalError={errorText}
      notice={renderNotice()}
      onClose={onClose}
      onSubmit={handleSubmit}
    >
      {confirming !== null ? (
        <Stack
          ref={confirmRef}
          gap="sm"
          tabIndex={-1}
          role="group"
          aria-label={t('mailbox:templates.reprocess.confirmTitle')}
          data-testid="reprocess-confirm"
          style={{ outline: 'none' }}
        >
          <Text fw={600}>
            {t('mailbox:templates.reprocess.confirmRange', {
              from: formatDateOnly(confirming.from, ''),
              to: formatDateOnly(confirming.to, ''),
            })}
          </Text>
          <Text>{t('mailbox:templates.reprocess.confirmHint')}</Text>
          <Group>
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              disabled={isSubmitting}
              onClick={() => {
                setConfirming(null);
                onEdit();
              }}
            >
              {t('mailbox:templates.reprocess.edit')}
            </Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap="md">
          <Text>{t('mailbox:templates.reprocess.hint', { days: EMAIL_REPROCESS_MAX_DAYS })}</Text>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
            {dayInput('from')}
            {dayInput('to')}
          </SimpleGrid>
        </Stack>
      )}
    </FormModalShell>
  );
}
