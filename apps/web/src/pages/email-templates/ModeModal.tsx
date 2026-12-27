import { Radio, Stack, Text } from '@mantine/core';
import { EMAIL_MODES, type EmailMode, type EmailTemplateDto } from '@vpm/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { translateApiError } from '../../i18n/api-error';
import { tokens } from '../../theme/tokens.gen';
import { CHOICE_STYLES } from '../sla/EffectiveFromField';
import type { LatestRecord } from '../users/useLatestRecord';
import { ConflictAlert } from '../customers/WriteFeedback';
import { modeLabel } from './template-form';

/** Hai chế độ này tạo hoặc đề xuất ticket, nên chưa dùng được khi chưa có quản lý ticket. */
const LOCKED_MODES: readonly EmailMode[] = ['HO_TRO', 'TU_DONG'];

/** Có dòng mô tả dưới nhãn, nên nút tròn canh theo dòng nhãn chứ không theo cả khối. */
const MODE_STYLES = {
  ...CHOICE_STYLES,
  body: { ...CHOICE_STYLES.body, alignItems: 'flex-start' },
  inner: { marginTop: `calc((${tokens.spacing['touch-target']} - var(--radio-size)) / 2)` },
  description: { marginTop: 0 },
} as const;

export interface ModeModalProps {
  /** Bản mẫu lúc mở hộp, hoặc bản vừa tải lại sau xung đột. GET nền không thay. */
  base: EmailTemplateDto;
  isSubmitting: boolean;
  submitDisabled: boolean;
  error: unknown;
  /** Khác `null` khi máy chủ đã báo lệch phiên bản. */
  conflict: (LatestRecord<EmailTemplateDto> & { reload: () => void }) | null;
  onLoadLatest: (latest: EmailTemplateDto) => void;
  onClose: () => void;
  onSubmit: (mode: EmailMode) => void;
}

export function ModeModal({
  base,
  isSubmitting,
  submitDisabled,
  error,
  conflict,
  onLoadLatest,
  onClose,
  onSubmit,
}: ModeModalProps) {
  const { t } = useTranslation(['mailbox', 'customers', 'errors']);
  const [picked, setPicked] = useState<{ base: EmailTemplateDto; mode: EmailMode } | null>(null);
  // Lựa chọn gắn với bản đã chọn, nên tải bản mới thì về lại chế độ mới nhất.
  const mode = picked?.base === base ? picked.mode : base.mode;

  return (
    <FormModalShell
      opened
      title={t('mailbox:templates.mode.title')}
      isSubmitting={isSubmitting}
      submitLabel={t('mailbox:templates.mode.submit')}
      cancelLabel={t('customers:sync.cancel')}
      submitDisabled={submitDisabled || conflict !== null || mode === base.mode}
      generalError={error === null ? null : translateApiError(t, error)}
      notice={conflict === null ? null : <ConflictAlert latest={conflict} onLoad={onLoadLatest} />}
      onClose={onClose}
      onSubmit={() => onSubmit(mode)}
    >
      <Text>{t('mailbox:templates.mode.current', { mode: modeLabel(t, base.mode) })}</Text>
      <Radio.Group
        label={t('mailbox:templates.mode.label')}
        value={mode}
        onChange={(value) => {
          const next = EMAIL_MODES.find((item) => item === value);
          if (next !== undefined) {
            setPicked({ base, mode: next });
          }
        }}
      >
        <Stack gap="sm" mt="xs">
          {EMAIL_MODES.map((item) => {
            const isLocked = LOCKED_MODES.includes(item);
            const description = t(`mailbox:templates.mode.descriptions.${item}`);
            return (
              <Radio
                key={item}
                value={item}
                label={modeLabel(t, item)}
                description={
                  isLocked ? `${description} ${t('mailbox:templates.mode.later')}` : description
                }
                disabled={isLocked || isSubmitting || conflict !== null}
                styles={MODE_STYLES}
              />
            );
          })}
        </Stack>
      </Radio.Group>
      {mode === 'OFF' && base.mode !== 'OFF' ? (
        <AdminAlert variant="warning">{t('mailbox:templates.mode.offWarning')}</AdminAlert>
      ) : null}
    </FormModalShell>
  );
}
