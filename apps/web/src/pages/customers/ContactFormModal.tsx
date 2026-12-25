import { Select, TextInput } from '@mantine/core';
import {
  CONTACT_GENDERS,
  type CatalogItemDto,
  type ContactDto,
  type CreateContactInput,
  type UpdateContactInput,
} from '@vpm/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { tokens } from '../../theme/tokens.gen';
import { SourceError } from '../users/SourceError';
import type { SourceState } from '../users/useDeniedQuery';
import type { LatestRecord } from '../users/useLatestRecord';
import {
  buildContactInput,
  buildContactUpdate,
  CONTACT_FORM_FIELDS,
  draftFromContact,
  emptyContactDraft,
  validateContactDraft,
  type ContactDraft,
  type ContactFormField,
} from './contact-form';
import { useFieldErrors } from './useFieldErrors';
import type { RecordModalTarget } from './useRecordModal';
import { ConflictAlert } from './WriteFeedback';

const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

export type ContactFormSubmitPayload =
  | { kind: 'create'; openSeq: number; input: CreateContactInput }
  | { kind: 'edit'; openSeq: number; id: number; input: UpdateContactInput };

export interface ContactFormModalProps {
  target: RecordModalTarget<ContactDto>;
  /** Danh mục giới tính, có cả mục đã ngừng dùng. */
  genders: SourceState<CatalogItemDto[]>;
  /** Khác `null` khi máy chủ đã báo lệch phiên bản. */
  conflict: (LatestRecord<ContactDto> & { reload: () => void }) | null;
  isSubmitting: boolean;
  submitError: unknown;
  onLatestLoaded: () => void;
  onClose: () => void;
  onSubmit: (payload: ContactFormSubmitPayload) => void;
}

interface FormState {
  draft: ContactDraft;
  base: ContactDto | null;
}

export function ContactFormModal({
  target,
  genders,
  conflict,
  isSubmitting,
  submitError,
  onLatestLoaded,
  onClose,
  onSubmit,
}: ContactFormModalProps) {
  const { t, i18n } = useTranslation(['customers', 'common']);
  const [form, setForm] = useState<FormState>(() =>
    target.kind === 'edit'
      ? { draft: draftFromContact(target.base), base: target.base }
      : { draft: emptyContactDraft(), base: null },
  );
  const errors = useFieldErrors(CONTACT_FORM_FIELDS, submitError);
  const { draft, base } = form;

  const change = <F extends ContactFormField>(field: F, value: ContactDraft[F]) => {
    setForm((prev) => ({ ...prev, draft: { ...prev.draft, [field]: value } }));
    errors.clear(field);
  };

  const loadLatest = (record: ContactDto) => {
    setForm({ draft: draftFromContact(record), base: record });
    errors.setClientErrors({});
    onLatestLoaded();
  };

  const handleSubmit = () => {
    const found = validateContactDraft(draft);
    errors.setClientErrors(found);
    const { gender } = draft;
    if (Object.keys(found).length > 0 || gender === null) {
      return;
    }
    const { openSeq } = target;
    onSubmit(
      base === null
        ? { kind: 'create', openSeq, input: buildContactInput({ ...draft, gender }) }
        : {
            kind: 'edit',
            openSeq,
            id: base.id,
            input: buildContactUpdate({ ...draft, gender }, base),
          },
    );
  };

  // Mã đã ngừng chỉ còn chọn được khi bản ghi đang dùng nó.
  const genderOptions = CONTACT_GENDERS.flatMap((code) => {
    const item = genders.data?.find((candidate) => candidate.code === code);
    const isInUse = code === draft.gender || code === base?.gender;
    if (!isInUse && item?.active !== true) {
      return [];
    }
    const label =
      item === undefined ? code : i18n.language === 'en' ? item.label_en : item.label_vi;
    return [
      {
        value: code,
        label: item?.active === false ? t('customers:contact.genderInactive', { label }) : label,
      },
    ];
  });

  const renderText = (
    field: Exclude<ContactFormField, 'gender'>,
    inputMode: 'text' | 'tel' | 'email' = 'text',
  ) => (
    <TextInput
      label={t(`customers:contact.fields.${field}`)}
      withAsterisk={field === 'name' || field === 'mobile_phone'}
      inputMode={inputMode}
      value={draft[field]}
      disabled={isSubmitting}
      error={errors.errorOf(field)}
      autoComplete="off"
      classNames={{ input: 'vpm-touch-input' }}
      styles={INPUT_STYLES}
      onChange={(event) => change(field, event.currentTarget.value)}
    />
  );

  return (
    <FormModalShell
      opened
      title={t(`customers:contact.${base === null ? 'createTitle' : 'editTitle'}`)}
      isSubmitting={isSubmitting}
      submitLabel={t(`customers:sync.${isSubmitting ? 'saving' : 'save'}`)}
      cancelLabel={conflict?.status === 'missing' ? t('common:close') : t('customers:sync.cancel')}
      submitDisabled={conflict !== null}
      generalError={errors.general}
      notice={conflict !== null ? <ConflictAlert latest={conflict} onLoad={loadLatest} /> : null}
      size="lg"
      onClose={onClose}
      onSubmit={handleSubmit}
    >
      {renderText('name')}
      <Select
        label={t('customers:contact.fields.gender')}
        description={genders.isPending ? t('customers:contact.genderLoading') : undefined}
        placeholder={t('customers:contact.genderPlaceholder')}
        withAsterisk
        data={genderOptions}
        value={draft.gender}
        allowDeselect={false}
        disabled={isSubmitting || !genders.isReady}
        error={errors.errorOf('gender')}
        classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
        styles={INPUT_STYLES}
        onChange={(value) => change('gender', value)}
      />
      {genders.isFailed ? (
        <SourceError testId="source-error-contact-genders" onRetry={genders.retry}>
          {t('customers:contact.genderLoadError')}
        </SourceError>
      ) : null}
      {renderText('title')}
      {renderText('duty')}
      {renderText('mobile_phone', 'tel')}
      {renderText('office_phone', 'tel')}
      {renderText('home_phone', 'tel')}
      {renderText('email', 'email')}
    </FormModalShell>
  );
}
