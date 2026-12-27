import {
  ActionIcon,
  Button,
  Checkbox,
  Group,
  Input,
  NumberInput,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { EMAIL_TEMPLATE_COLUMN_KEYS, type EmailTemplateDto } from '@vpm/shared';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { tokens } from '../../theme/tokens.gen';
import { useFieldErrors } from '../customers/useFieldErrors';
import { ConflictAlert } from '../customers/WriteFeedback';
import { CHOICE_STYLES } from '../sla/EffectiveFromField';
import type { LatestRecord } from '../users/useLatestRecord';
import {
  columnField,
  columnPeers,
  MAX_SENDERS,
  senderField,
  senderPeers,
  validateTemplateDraft,
  type TemplateDraft,
} from './template-form';

const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };
const INPUT_CLASSES = { input: 'vpm-touch-input' };
const REMOVE_VARS = () => ({
  root: {
    '--ai-color': tokens.components['button-danger'].textColor,
    '--ai-hover': tokens.components['button-danger-hover'].backgroundColor,
    '--ai-hover-color': tokens.components['button-danger-hover'].textColor,
  },
});

/** Lỗi của lần gửi gần nhất, kèm các ô có lúc gửi để nối đúng đường dẫn máy chủ trả về. */
export interface TemplateFailure {
  error: unknown;
  fields: string[];
}

export interface EmailTemplateFormProps {
  /** Nháp đang hiện. Màn cha đặt `key` theo số này, và bỏ lời gọi mang số cũ. */
  draftSeq: number;
  draft: TemplateDraft;
  base: EmailTemplateDto;
  isLocked: boolean;
  isSaving: boolean;
  canSave: boolean;
  canDiscard: boolean;
  failure: TemplateFailure | null;
  /** Khác `null` khi máy chủ đã báo lệch phiên bản. */
  conflict: (LatestRecord<EmailTemplateDto> & { reload: () => void }) | null;
  onChange: (draftSeq: number, update: (draft: TemplateDraft) => TemplateDraft) => void;
  onSave: (draftSeq: number) => void;
  onDiscard: (draftSeq: number) => void;
  onLoadLatest: (draftSeq: number, latest: EmailTemplateDto) => void;
}

export function EmailTemplateForm({
  draftSeq,
  draft,
  base,
  isLocked,
  isSaving,
  canSave,
  canDiscard,
  failure,
  conflict,
  onChange,
  onSave,
  onDiscard,
  onLoadLatest,
}: EmailTemplateFormProps) {
  const { t } = useTranslation('mailbox');
  const errors = useFieldErrors<string>(failure?.fields ?? [], failure?.error ?? null);
  const sendersError = errors.errorOf('senders');
  const columnsError = errors.errorOf('columns');

  const change = (patch: Partial<TemplateDraft>, ...cleared: string[]) => {
    onChange(draftSeq, (prev) => ({ ...prev, ...patch }));
    errors.clear(...cleared);
  };
  // Thêm, xóa dòng làm lệch chỉ số, nên lỗi cũ của cả danh sách không còn đúng chỗ.
  const changeSenders = (update: (senders: string[]) => string[]) => {
    onChange(draftSeq, (prev) => ({ ...prev, senders: update(prev.senders) }));
    errors.clear('senders', ...draft.senders.map((_, index) => senderField(index)));
  };

  const handleSave = () => {
    const found = validateTemplateDraft(draft, base);
    errors.setClientErrors(found);
    if (Object.keys(found).length === 0) {
      onSave(draftSeq);
    }
  };

  return (
    <Stack gap="lg">
      {conflict !== null ? (
        <ConflictAlert latest={conflict} onLoad={(latest) => onLoadLatest(draftSeq, latest)} />
      ) : null}

      <TextInput
        label={t('templates.fields.name')}
        autoComplete="off"
        value={draft.name}
        disabled={isLocked}
        error={errors.errorOf('name')}
        classNames={INPUT_CLASSES}
        styles={INPUT_STYLES}
        onChange={(event) => change({ name: event.currentTarget.value }, 'name')}
      />

      <Stack gap="xs" data-testid="template-senders" style={{ minWidth: 0 }}>
        <Title order={3} size="sm">
          {t('templates.senders.title')}
        </Title>
        <Text size="sm" c={tokens.colors.muted}>
          {t('templates.senders.hint', { max: MAX_SENDERS })}
        </Text>
        {draft.senders.map((sender, index) => (
          <Group key={index} gap="xs" wrap="nowrap" align="flex-start">
            <TextInput
              aria-label={t('templates.senders.row', { index: index + 1 })}
              inputMode="email"
              autoComplete="off"
              value={sender}
              disabled={isLocked}
              error={errors.errorOf(senderField(index))}
              style={{ flex: 1, minWidth: 0 }}
              classNames={INPUT_CLASSES}
              styles={INPUT_STYLES}
              onChange={(event) => {
                const { value } = event.currentTarget;
                onChange(draftSeq, (prev) => ({
                  ...prev,
                  senders: prev.senders.map((item, at) => (at === index ? value : item)),
                }));
                errors.clear('senders', ...senderPeers(draft, index));
              }}
            />
            <ActionIcon
              type="button"
              variant="subtle"
              vars={REMOVE_VARS}
              size={tokens.components.input.height}
              className="vpm-touch-control"
              disabled={isLocked || draft.senders.length === 1}
              aria-label={t('templates.senders.remove', { index: index + 1 })}
              // Nhấn chuột không được lấy tiêu điểm của ô đang nhập, vì nút sẽ mất cùng dòng bị xóa.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => changeSenders((prev) => prev.filter((_, at) => at !== index))}
            >
              <IconTrash size={18} aria-hidden="true" />
            </ActionIcon>
          </Group>
        ))}
        {sendersError !== null ? <Input.Error role="alert">{sendersError}</Input.Error> : null}
        <Group>
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            disabled={isLocked || draft.senders.length >= MAX_SENDERS}
            leftSection={<IconPlus size={16} aria-hidden="true" />}
            onClick={() => changeSenders((prev) => [...prev, ''])}
          >
            {t('templates.senders.add')}
          </Button>
        </Group>
      </Stack>

      <Stack gap="xs" data-testid="template-columns">
        <Title order={3} size="sm">
          {t('templates.columns.title')}
        </Title>
        <Text size="sm" c={tokens.colors.muted}>
          {t('templates.columns.hint')}
        </Text>
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="md">
          {EMAIL_TEMPLATE_COLUMN_KEYS.map((key) => (
            <TextInput
              key={key}
              label={t(`templates.columns.${key}`)}
              autoComplete="off"
              value={draft.columns[key]}
              disabled={isLocked}
              error={errors.errorOf(columnField(key))}
              classNames={INPUT_CLASSES}
              styles={INPUT_STYLES}
              onChange={(event) => {
                const { value } = event.currentTarget;
                onChange(draftSeq, (prev) => ({
                  ...prev,
                  columns: { ...prev.columns, [key]: value },
                }));
                errors.clear('columns', ...columnPeers(draft, key));
              }}
            />
          ))}
        </SimpleGrid>
        {columnsError !== null ? <Input.Error role="alert">{columnsError}</Input.Error> : null}
      </Stack>

      <Stack gap="xs">
        <Checkbox
          label={t('templates.dmarc.label')}
          checked={draft.require_dmarc_pass}
          disabled={isLocked}
          error={errors.errorOf('require_dmarc_pass')}
          styles={CHOICE_STYLES}
          onChange={(event) =>
            change({ require_dmarc_pass: event.currentTarget.checked }, 'require_dmarc_pass')
          }
        />
        {draft.require_dmarc_pass ? null : (
          <AdminAlert variant="warning">{t('templates.dmarc.offWarning')}</AdminAlert>
        )}
      </Stack>

      <NumberInput
        label={t('templates.repeatWindow.label')}
        description={t('templates.repeatWindow.hint')}
        value={draft.repeat_window_hours}
        allowDecimal={false}
        allowNegative={false}
        // Không tự kéo về khoảng cho phép: người dùng phải thấy lỗi của số mình nhập.
        clampBehavior="none"
        hideControls
        inputMode="numeric"
        disabled={isLocked}
        error={errors.errorOf('repeat_window_hours')}
        style={{ maxWidth: 360 }}
        classNames={INPUT_CLASSES}
        styles={INPUT_STYLES}
        onChange={(value) =>
          change({ repeat_window_hours: value === '' ? '' : Number(value) }, 'repeat_window_hours')
        }
      />

      {errors.general !== null ? <AdminAlert variant="danger">{errors.general}</AdminAlert> : null}
      <Group gap="sm" wrap="wrap">
        <Button
          type="button"
          className="vpm-touch-control"
          disabled={!canSave}
          loading={isSaving}
          onClick={handleSave}
        >
          {t(`templates.form.${isSaving ? 'saving' : 'save'}`)}
        </Button>
        <Button
          type="button"
          variant="default"
          className="vpm-touch-control"
          disabled={!canDiscard}
          onClick={() => onDiscard(draftSeq)}
        >
          {t('templates.form.discard')}
        </Button>
      </Group>
    </Stack>
  );
}
