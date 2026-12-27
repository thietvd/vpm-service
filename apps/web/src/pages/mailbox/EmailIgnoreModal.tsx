import { Text, Textarea } from '@mantine/core';
import { ignoreEmailSchema, type EmailDetailDto, type IgnoreEmailInput } from '@vpm/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { tokens } from '../../theme/tokens.gen';
import { useFieldErrors } from '../customers/useFieldErrors';
import { ConflictAlert } from '../customers/WriteFeedback';
import type { LatestRecord } from '../users/useLatestRecord';

const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

export interface EmailModalProps<T> {
  /** Bản thư lúc mở hộp, hoặc bản vừa tải lại sau xung đột. GET nền không thay. */
  base: EmailDetailDto;
  isSubmitting: boolean;
  isLocked: boolean;
  error: unknown;
  /** Khác `null` khi máy chủ đã báo lệch phiên bản. */
  conflict: (LatestRecord<EmailDetailDto> & { reload: () => void }) | null;
  onLoadLatest: (latest: EmailDetailDto) => void;
  onClose: () => void;
  onSubmit: (input: T) => void;
}

export function EmailIgnoreModal({
  base,
  isSubmitting,
  isLocked,
  error,
  conflict,
  onLoadLatest,
  onClose,
  onSubmit,
}: EmailModalProps<IgnoreEmailInput>) {
  const { t } = useTranslation(['mailbox', 'customers']);
  // Tải bản mới chỉ đổi `base`, nên ghi chú còn nguyên.
  const [note, setNote] = useState('');
  const errors = useFieldErrors(['note'], error);

  const handleSubmit = () => {
    const parsed = ignoreEmailSchema.safeParse({ base_version: base.version, note });
    if (parsed.success) {
      onSubmit(parsed.data);
    } else {
      errors.setClientErrors({
        note: `mailbox:actions.ignore.errors.${note.trim() === '' ? 'required' : 'tooLong'}`,
      });
    }
  };

  return (
    <FormModalShell
      opened
      title={t('mailbox:actions.ignore.title')}
      isSubmitting={isSubmitting}
      submitLabel={t('mailbox:actions.names.IGNORE')}
      cancelLabel={t('customers:sync.cancel')}
      submitDisabled={isLocked}
      generalError={errors.general}
      notice={
        conflict === null ? null : (
          <>
            <ConflictAlert latest={conflict} onLoad={onLoadLatest} />
            <Text size="sm">{t('mailbox:actions.ignore.noteKept')}</Text>
          </>
        )
      }
      onClose={onClose}
      onSubmit={handleSubmit}
    >
      <AdminAlert variant="warning">{t('mailbox:actions.ignore.warning')}</AdminAlert>
      <Textarea
        label={t('mailbox:actions.ignore.note')}
        description={t('mailbox:actions.ignore.noteHint')}
        value={note}
        disabled={isLocked}
        error={errors.errorOf('note')}
        autosize
        minRows={3}
        classNames={{ input: 'vpm-touch-input' }}
        styles={INPUT_STYLES}
        onChange={(event) => {
          errors.clear('note');
          setNote(event.currentTarget.value);
        }}
      />
    </FormModalShell>
  );
}
