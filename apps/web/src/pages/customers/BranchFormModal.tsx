import { Select, TextInput } from '@mantine/core';
import {
  BRANCH_TYPES,
  type BranchDto,
  type CatalogItemDto,
  type CreateBranchInput,
  type UpdateBranchInput,
} from '@vpm/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { tokens } from '../../theme/tokens.gen';
import { SourceError } from '../users/SourceError';
import type { SourceState } from '../users/useDeniedQuery';
import type { LatestRecord } from '../users/useLatestRecord';
import {
  BRANCH_FORM_FIELDS,
  buildBranchInput,
  buildBranchUpdate,
  draftFromBranch,
  emptyBranchDraft,
  validateBranchDraft,
  type BranchDraft,
  type BranchFormField,
} from './branch-form';
import { useFieldErrors } from './useFieldErrors';
import type { RecordModalTarget } from './useRecordModal';
import { ConflictAlert } from './WriteFeedback';

const NO_TYPE = '__none__';
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

export type BranchFormSubmitPayload =
  | { kind: 'create'; openSeq: number; input: CreateBranchInput }
  | { kind: 'edit'; openSeq: number; id: number; input: UpdateBranchInput };

export interface BranchFormModalProps {
  target: RecordModalTarget<BranchDto>;
  /** Danh mục loại chi nhánh, có cả mục đã ngừng dùng. */
  types: SourceState<CatalogItemDto[]>;
  /** Khác `null` khi máy chủ đã báo lệch phiên bản. */
  conflict: (LatestRecord<BranchDto> & { reload: () => void }) | null;
  isSubmitting: boolean;
  submitError: unknown;
  onLatestLoaded: () => void;
  onClose: () => void;
  onSubmit: (payload: BranchFormSubmitPayload) => void;
}

interface FormState {
  draft: BranchDraft;
  base: BranchDto | null;
}

export function BranchFormModal({
  target,
  types,
  conflict,
  isSubmitting,
  submitError,
  onLatestLoaded,
  onClose,
  onSubmit,
}: BranchFormModalProps) {
  const { t, i18n } = useTranslation(['customers', 'common']);
  const [form, setForm] = useState<FormState>(() =>
    target.kind === 'edit'
      ? { draft: draftFromBranch(target.base), base: target.base }
      : { draft: emptyBranchDraft(), base: null },
  );
  const errors = useFieldErrors(BRANCH_FORM_FIELDS, submitError);
  const { draft, base } = form;

  const change = <F extends BranchFormField>(field: F, value: BranchDraft[F]) => {
    setForm((prev) => ({ ...prev, draft: { ...prev.draft, [field]: value } }));
    errors.clear(field);
  };

  const loadLatest = (record: BranchDto) => {
    setForm({ draft: draftFromBranch(record), base: record });
    errors.setClientErrors({});
    onLatestLoaded();
  };

  const handleSubmit = () => {
    const found = validateBranchDraft(draft);
    errors.setClientErrors(found);
    if (Object.keys(found).length > 0) {
      return;
    }
    const { openSeq } = target;
    onSubmit(
      base === null
        ? { kind: 'create', openSeq, input: buildBranchInput(draft) }
        : { kind: 'edit', openSeq, id: base.id, input: buildBranchUpdate(draft, base) },
    );
  };

  // Mã đã ngừng chỉ còn chọn được khi bản ghi đang dùng nó.
  const typeOptions = BRANCH_TYPES.flatMap((code) => {
    const item = types.data?.find((candidate) => candidate.code === code);
    const isInUse = code === draft.type || code === base?.type;
    if (!isInUse && item?.active !== true) {
      return [];
    }
    const label =
      item === undefined ? code : i18n.language === 'en' ? item.label_en : item.label_vi;
    return [
      {
        value: code,
        label: item?.active === false ? t('customers:branch.typeInactive', { label }) : label,
      },
    ];
  });

  const renderText = (
    field: Exclude<BranchFormField, 'type'>,
    description?: string,
    required = false,
  ) => (
    <TextInput
      label={t(`customers:branch.fields.${field}`)}
      description={description}
      withAsterisk={required}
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
      title={t(`customers:branch.${base === null ? 'createTitle' : 'editTitle'}`)}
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
      {renderText('name', undefined, true)}
      {renderText('address')}
      <Select
        label={t('customers:branch.fields.type')}
        description={types.isPending ? t('customers:branch.typeLoading') : undefined}
        data={[{ value: NO_TYPE, label: t('customers:branch.typeNone') }, ...typeOptions]}
        value={draft.type ?? NO_TYPE}
        allowDeselect={false}
        disabled={isSubmitting || !types.isReady}
        error={errors.errorOf('type')}
        classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
        styles={INPUT_STYLES}
        onChange={(value) => change('type', value === null || value === NO_TYPE ? null : value)}
      />
      {types.isFailed ? (
        <SourceError testId="source-error-branch-types" onRetry={types.retry}>
          {t('customers:branch.typeLoadError')}
        </SourceError>
      ) : null}
      {renderText('cit_company')}
      {renderText('latitude', t('customers:branch.latitudeHint'))}
      {renderText('longitude', t('customers:branch.longitudeHint'))}
    </FormModalShell>
  );
}
