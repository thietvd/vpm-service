import { Checkbox, Select, TextInput } from '@mantine/core';
import {
  CUSTOMER_LEVELS,
  type CreateCustomerInput,
  type CustomerDto,
  type UpdateCustomerInput,
} from '@vpm/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { tokens } from '../../theme/tokens.gen';
import type { LatestRecord } from '../users/useLatestRecord';
import {
  buildCustomerInput,
  buildCustomerUpdate,
  CUSTOMER_FORM_FIELDS,
  draftFromCustomer,
  emptyCustomerDraft,
  validateCustomerDraft,
  type CustomerDraft,
  type CustomerFormField,
} from './customer-form';
import { useFieldErrors } from './useFieldErrors';
import type { RecordModalTarget } from './useRecordModal';
import { ConflictAlert } from './WriteFeedback';

const NO_LEVEL = '__none__';
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };
const CHECKBOX_STYLES = {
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

export type CustomerFormSubmitPayload =
  | { kind: 'create'; openSeq: number; input: CreateCustomerInput }
  | { kind: 'edit'; openSeq: number; id: number; input: UpdateCustomerInput };

export interface CustomerFormModalProps {
  target: RecordModalTarget<CustomerDto>;
  /** Khác `null` khi máy chủ đã báo lệch phiên bản. */
  conflict: (LatestRecord<CustomerDto> & { reload: () => void }) | null;
  isSubmitting: boolean;
  submitError: unknown;
  onLatestLoaded: () => void;
  onClose: () => void;
  onSubmit: (payload: CustomerFormSubmitPayload) => void;
}

interface FormState {
  draft: CustomerDraft;
  base: CustomerDto | null;
}

export function CustomerFormModal({
  target,
  conflict,
  isSubmitting,
  submitError,
  onLatestLoaded,
  onClose,
  onSubmit,
}: CustomerFormModalProps) {
  const { t } = useTranslation(['customers', 'common']);
  const [form, setForm] = useState<FormState>(() =>
    target.kind === 'edit'
      ? { draft: draftFromCustomer(target.base), base: target.base }
      : { draft: emptyCustomerDraft(), base: null },
  );
  const errors = useFieldErrors(CUSTOMER_FORM_FIELDS, submitError);
  const { draft, base } = form;

  const change = <F extends CustomerFormField>(field: F, value: CustomerDraft[F]) => {
    setForm((prev) => ({ ...prev, draft: { ...prev.draft, [field]: value } }));
    errors.clear(field);
  };

  const loadLatest = (record: CustomerDto) => {
    setForm({ draft: draftFromCustomer(record), base: record });
    errors.setClientErrors({});
    onLatestLoaded();
  };

  const handleSubmit = () => {
    const found = validateCustomerDraft(draft);
    errors.setClientErrors(found);
    if (Object.keys(found).length > 0) {
      return;
    }
    const { openSeq } = target;
    onSubmit(
      base === null
        ? { kind: 'create', openSeq, input: buildCustomerInput(draft) }
        : { kind: 'edit', openSeq, id: base.id, input: buildCustomerUpdate(draft, base) },
    );
  };

  const renderText = (field: 'name' | 'alias' | 'register_address' | 'email') => (
    <TextInput
      label={t(`customers:customer.fields.${field}`)}
      withAsterisk={field === 'name' || field === 'register_address'}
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
      title={t(`customers:customer.${base === null ? 'createTitle' : 'editTitle'}`)}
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
      {renderText('alias')}
      {renderText('register_address')}
      {renderText('email')}
      <Select
        label={t('customers:customer.fields.level')}
        data={[
          { value: NO_LEVEL, label: t('customers:customer.levelNone') },
          ...CUSTOMER_LEVELS.map((level) => ({
            value: level,
            label: t(`customers:customer.levels.${level}`),
          })),
        ]}
        value={draft.level ?? NO_LEVEL}
        allowDeselect={false}
        disabled={isSubmitting}
        error={errors.errorOf('level')}
        classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
        styles={INPUT_STYLES}
        onChange={(value) => change('level', value === null || value === NO_LEVEL ? null : value)}
      />
      <Checkbox
        label={t('customers:customer.activeLabel')}
        description={base === null ? undefined : t('customers:customer.activeHint')}
        checked={draft.active}
        disabled={isSubmitting}
        error={errors.errorOf('active')}
        styles={CHECKBOX_STYLES}
        onChange={(event) => change('active', event.currentTarget.checked)}
      />
    </FormModalShell>
  );
}
