import { Button, Group, Select, SimpleGrid, Textarea, TextInput } from '@mantine/core';
import { IconRestore } from '@tabler/icons-react';
import type { EmailDetailDto, ParsedEmailV1, UpdateEmailManualInput } from '@vpm/shared';
import type { TFunction } from 'i18next';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { useRevocations } from '../../queries/mail-marks';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { useFieldErrors } from '../customers/useFieldErrors';
import { ConflictAlert } from '../customers/WriteFeedback';
import type { LatestRecord } from '../users/useLatestRecord';
import { formatUserDateTime } from '../users/user-helpers';
import {
  EmailEquipmentPicker,
  useEquipmentSearch,
  type PickedEquipment,
} from './EmailEquipmentPicker';
import type { EmailModalProps } from './EmailIgnoreModal';
import { codeLabel } from './mailbox-format';
import {
  draftFrom,
  EMPTY_MANUAL_DRAFT,
  MANUAL_FIELDS,
  toManualInput,
  type ManualDraft,
  type ManualField,
} from './manual-form';

const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };
const INPUT_CLASS_NAMES = { input: 'vpm-touch-input' };
const USE_PARSED = '__parsed__';

interface ModalForm {
  base: EmailDetailDto;
  draft: ManualDraft;
  picked: PickedEquipment | null;
  needsRepick: boolean;
}

const formOf = (base: EmailDetailDto): ModalForm => ({
  base,
  draft: draftFrom(base),
  picked: base.manual?.equipment ?? null,
  needsRepick: false,
});

export type BaseEquipmentStatus = 'ok' | 'unconfirmed' | 'changed';

export interface EmailManualModalProps extends EmailModalProps<UpdateEmailManualInput> {
  isMailAllowedNow?: () => boolean;
  baseEquipment?: BaseEquipmentStatus;
  latest?: LatestRecord<EmailDetailDto> & { reload: () => void };
}

export function EmailManualModal({
  base,
  isSubmitting,
  isLocked,
  error,
  conflict,
  isMailAllowedNow,
  baseEquipment = 'ok',
  latest,
  onLoadLatest,
  onClose,
  onSubmit,
}: EmailManualModalProps) {
  const { t } = useTranslation(['mailbox', 'customers']);
  const { me } = useSession();
  const revocations = useRevocations(me?.id ?? null);
  const [seenEquipmentRevoked, setSeenEquipmentRevoked] = useState(() => revocations.equipment);
  const [stored, setForm] = useState<ModalForm>(() => formOf(base));
  // `base` chỉ đổi khi người dùng bấm "Tải bản mới", lúc đó nháp cũ bị thay.
  let form = stored.base === base ? stored : formOf(base);
  if (form !== stored) {
    setForm(form);
  }
  const errors = useFieldErrors(MANUAL_FIELDS, error, {
    codeToField: { EMAIL_EQUIPMENT_INVALID: 'equipment_id' },
  });
  const search = useEquipmentSearch(
    base.customer?.id ?? null,
    base.parsed?.terminal_no ?? null,
    isMailAllowedNow,
  );
  if (revocations.equipment > seenEquipmentRevoked) {
    setSeenEquipmentRevoked(revocations.equipment);
    const baseEquipmentId = base.manual?.equipment?.id ?? null;
    if (search.isAllowed && form.picked !== null && form.picked.id !== baseEquipmentId) {
      form = {
        ...form,
        draft: { ...form.draft, equipment_id: null },
        picked: null,
        needsRepick: true,
      };
      setForm(form);
    }
  }
  const { draft } = form;
  const needsRepick = form.needsRepick && search.isAllowed;
  const hideBaseEquipment = baseEquipment !== 'ok';
  const isBaseEquipmentUnconfirmed = baseEquipment === 'unconfirmed';
  const baseEquipmentId = base.manual?.equipment?.id ?? null;
  const displayedFormPicked =
    hideBaseEquipment && form.picked !== null && form.picked.id === baseEquipmentId
      ? null
      : form.picked;
  const displayedBaseEquipment = hideBaseEquipment ? null : (base.manual?.equipment ?? null);
  // Không chọn được máy thì gửi lại máy đang có, nên cũng hiện đúng máy đó.
  const picked = search.isAllowed ? displayedFormPicked : displayedBaseEquipment;
  const timeRef = useRef<HTMLInputElement>(null);
  const reads = base.parsed === null ? null : readValues(t, base.parsed);
  const readText = (field: ManualField): string | null =>
    reads === null
      ? null
      : t(
          `mailbox:actions.edit.${isFromDirectory(base.parsed, field) ? 'readDirectory' : 'read'}`,
          {
            value: reads[field] || t('mailbox:emptyValue'),
          },
        );

  const change = (patch: Partial<ManualDraft>) => {
    errors.clear(...MANUAL_FIELDS.filter((field) => Object.hasOwn(patch, field)));
    setForm((prev) => ({ ...prev, draft: { ...prev.draft, ...patch } }));
  };
  const pickEquipment = (next: PickedEquipment | null) => {
    errors.clear('equipment_id');
    setForm((prev) => ({
      ...prev,
      draft: { ...prev.draft, equipment_id: next?.id ?? null },
      picked: next,
      needsRepick: false,
    }));
  };
  const resetAll = () => {
    errors.clear(...MANUAL_FIELDS);
    // Ngày gõ dở không nằm trong nháp, nên phải xóa thẳng trên ô.
    if (timeRef.current !== null) {
      timeRef.current.value = '';
    }
    setForm((prev) => ({
      ...prev,
      draft: EMPTY_MANUAL_DRAFT,
      picked: null,
      needsRepick: false,
    }));
  };
  const loadLatest = (latest: EmailDetailDto) => {
    errors.clear(...MANUAL_FIELDS);
    onLoadLatest(latest);
  };

  const handleSubmit = () => {
    if (needsRepick || baseEquipment !== 'ok') {
      return;
    }
    const result = toManualInput(draft, base, { canViewEquipment: search.isAllowed });
    const fieldErrors = result.ok ? {} : result.errors;
    // Trình duyệt trả ô trống cho ngày gõ dở hoặc không có thật, gửi đi là mất giờ đang có.
    if (timeRef.current?.validity.badInput) {
      fieldErrors.fault_start_time = 'mailbox:actions.edit.errors.fault_start_time';
    }
    if (result.ok && Object.keys(fieldErrors).length === 0) {
      onSubmit(result.input);
    } else {
      errors.setClientErrors(fieldErrors);
    }
  };

  const textProps = (field: Exclude<ManualField, 'equipment_id' | 'tower'>) => ({
    label: t(`mailbox:actions.edit.fields.${field}`),
    description: readText(field),
    value: draft[field],
    disabled: isLocked,
    error: errors.errorOf(field),
    classNames: INPUT_CLASS_NAMES,
    styles: INPUT_STYLES,
    onChange: (event: { currentTarget: { value: string } }) =>
      change({ [field]: event.currentTarget.value }),
  });

  const unconfirmedFailedNotice =
    conflict === null && isBaseEquipmentUnconfirmed && latest?.status === 'failed' ? (
      <AdminAlert
        variant="warning"
        action={
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            onClick={latest.reload}
          >
            {t('customers:sync.reload')}
          </Button>
        }
      >
        {t('customers:sync.latestFailed')}
      </AdminAlert>
    ) : null;

  return (
    <FormModalShell
      opened
      size="xl"
      title={t('mailbox:actions.edit.title')}
      isSubmitting={isSubmitting}
      submitLabel={t('customers:sync.save')}
      cancelLabel={t('customers:sync.cancel')}
      submitDisabled={isLocked || isBaseEquipmentUnconfirmed}
      generalError={errors.general}
      notice={
        conflict !== null ? (
          <ConflictAlert latest={conflict} onLoad={loadLatest} />
        ) : (
          unconfirmedFailedNotice
        )
      }
      onClose={onClose}
      onSubmit={handleSubmit}
    >
      <Group justify="space-between" align="center" wrap="wrap" gap="sm">
        <span style={{ flex: '1 1 240px', minWidth: 0 }}>{t('mailbox:actions.edit.hint')}</span>
        <Button
          type="button"
          variant="default"
          className="vpm-touch-control"
          disabled={isLocked}
          leftSection={<IconRestore size={16} aria-hidden="true" />}
          onClick={resetAll}
        >
          {t('mailbox:actions.edit.reset')}
        </Button>
      </Group>

      <EmailEquipmentPicker
        search={search}
        picked={picked}
        hiddenEquipmentId={hideBaseEquipment ? baseEquipmentId : null}
        needsRepick={needsRepick}
        readText={readText('equipment_id')}
        isLocked={isLocked}
        error={
          needsRepick ? t('mailbox:actions.edit.equipment.repick') : errors.errorOf('equipment_id')
        }
        onPick={pickEquipment}
      />

      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
        <TextInput {...textProps('reference_no')} />
        <TextInput
          {...textProps('fault_start_time')}
          ref={timeRef}
          type="datetime-local"
          max="9999-12-31T23:59"
        />
        <Select
          label={t('mailbox:actions.edit.fields.tower')}
          description={readText('tower')}
          data={[
            { value: USE_PARSED, label: t('mailbox:actions.edit.useParsed') },
            { value: 'LEFT', label: codeLabel(t, 'towers', 'LEFT') },
            { value: 'RIGHT', label: codeLabel(t, 'towers', 'RIGHT') },
          ]}
          value={draft.tower === '' ? USE_PARSED : draft.tower}
          allowDeselect={false}
          disabled={isLocked}
          error={errors.errorOf('tower')}
          classNames={{ ...INPUT_CLASS_NAMES, option: 'vpm-touch-control' }}
          styles={INPUT_STYLES}
          onChange={(value) =>
            change({ tower: value === 'LEFT' || value === 'RIGHT' ? value : '' })
          }
        />
        <TextInput {...textProps('contact_name')} />
        <TextInput {...textProps('contact_phone')} inputMode="tel" />
      </SimpleGrid>
      <Textarea {...textProps('fault_description')} autosize minRows={3} maxRows={8} />
    </FormModalShell>
  );
}

/** Liên hệ hệ thống tự chọn có thể lấy từ danh bạ của máy, không phải từ thư. */
const isFromDirectory = (parsed: ParsedEmailV1 | null, field: ManualField): boolean =>
  (field === 'contact_name' || field === 'contact_phone') &&
  parsed?.enrich?.contact?.source === 'DANH_BA';

/** Bản máy đọc của từng ô, để người sửa biết để trống thì hệ thống dùng gì. */
function readValues(t: TFunction, parsed: ParsedEmailV1): Record<ManualField, string | null> {
  const contact =
    parsed.enrich?.contact ?? parsed.contacts.find(({ phone }) => phone !== null) ?? null;
  return {
    equipment_id: parsed.terminal_no,
    reference_no: parsed.reference_no,
    fault_start_time: formatUserDateTime(parsed.fault_start_time, ''),
    fault_description: parsed.fault_description,
    tower: codeLabel(t, 'towers', parsed.tower.tower),
    contact_name: contact?.name ?? null,
    contact_phone: contact?.phone ?? null,
  };
}
