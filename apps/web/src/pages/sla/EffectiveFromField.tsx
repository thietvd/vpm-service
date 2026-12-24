import { Radio, Stack, TextInput } from '@mantine/core';
import type { WorkCalendarDto } from '@vpm/shared';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { tokens } from '../../theme/tokens.gen';
import { earliestEffectiveLocal, isPendingEffective, type EffectiveChoice } from './calendar-form';
import { formatSlaDateTime } from './sla-helpers';

const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

/** Ô chọn cao đủ vùng bấm, dùng chung cho Radio và Checkbox của màn lịch. */
export const CHOICE_STYLES = {
  root: { minHeight: tokens.spacing['touch-target'], display: 'flex', alignItems: 'center' },
  body: { width: '100%', alignItems: 'center' },
  labelWrapper: { flex: 1, minWidth: 0 },
  label: {
    display: 'flex',
    alignItems: 'center',
    minHeight: tokens.spacing['touch-target'],
    minWidth: tokens.spacing['touch-target'],
    width: '100%',
  },
} as const;

export interface EffectiveFromFieldProps {
  /** Bản gốc đang sửa, null khi tạo lịch mới. */
  base: WorkCalendarDto | null;
  choice: EffectiveChoice;
  readOnly: boolean;
  error?: string;
  /** Lựa chọn cũ vừa bị đưa về mặc định vì không hợp với bản mới. */
  wasReset?: boolean;
  onChange: (choice: EffectiveChoice) => void;
}

export function EffectiveFromField({
  base,
  choice,
  readOnly,
  error,
  wasReset = false,
  onChange,
}: EffectiveFromFieldProps) {
  const { t } = useTranslation('sla');
  // Mốc hẹn có thể tới trong lúc hộp đang mở, khi đó lựa chọn "giữ" vẫn phải thấy được.
  const canKeep = base !== null && (choice.mode === 'keep' || isPendingEffective(base, new Date()));

  const selectMode = (mode: string) => {
    if (mode === 'at') {
      onChange({ mode: 'at', local: base !== null && canKeep ? earliestEffectiveLocal(base) : '' });
    } else if (mode === 'keep' || mode === 'now') {
      onChange({ mode });
    }
  };

  return (
    <Stack gap="xs" style={{ minWidth: 0 }}>
      {wasReset ? (
        <div data-testid="sla-effective-reset">
          <AdminAlert variant="warning">{t('sla:calendars.effective.resetNotice')}</AdminAlert>
        </div>
      ) : null}
      <Radio.Group
        label={t('sla:calendars.effective.label')}
        value={choice.mode}
        error={choice.mode === 'at' ? undefined : error}
        onChange={selectMode}
      >
        {canKeep ? (
          <Radio
            value="keep"
            label={t('sla:calendars.effective.keep', {
              time: formatSlaDateTime(base.effective_from, ''),
            })}
            disabled={readOnly}
            styles={CHOICE_STYLES}
            data-testid="sla-effective-keep"
          />
        ) : (
          <Radio
            value="now"
            label={t('sla:calendars.effective.now')}
            disabled={readOnly}
            styles={CHOICE_STYLES}
            data-testid="sla-effective-now"
          />
        )}
        <Radio
          value="at"
          label={t('sla:calendars.effective.at')}
          disabled={readOnly}
          styles={CHOICE_STYLES}
          data-testid="sla-effective-at"
        />
      </Radio.Group>
      {choice.mode === 'at' ? (
        <TextInput
          type="datetime-local"
          label={t('sla:calendars.effective.local')}
          description={
            base !== null
              ? t('sla:calendars.effective.earliest', {
                  time: formatSlaDateTime(`${earliestEffectiveLocal(base)}:00+07:00`, ''),
                })
              : undefined
          }
          value={choice.local}
          readOnly={readOnly}
          error={error}
          classNames={{ input: 'vpm-touch-input' }}
          styles={INPUT_STYLES}
          data-testid="sla-effective-local"
          onChange={(event) => onChange({ mode: 'at', local: event.currentTarget.value })}
        />
      ) : null}
    </Stack>
  );
}
