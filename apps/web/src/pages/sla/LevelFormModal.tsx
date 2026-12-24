import { Button, Card, Checkbox, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type {
  CreateSlaLevelInput,
  SlaCommitmentInput,
  SlaLevelDto,
  UpdateSlaLevelInput,
} from '@vpm/shared';
import type { TFunction } from 'i18next';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import { tokens } from '../../theme/tokens.gen';
import {
  buildLevelCreate,
  buildLevelUpdate,
  draftFromLevel,
  mergeLevelDraft,
  type CommitmentDraft,
  type LevelDraft,
} from './sla-form';
import {
  isStalePhaseBlockingSave,
  isStalePhaseReadOnly,
  StaleVersionPanel,
  type StalePhase,
  type StaleResolutionChoice,
} from './StaleVersionPanel';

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

const COMMITMENT_FIELD_SET = new Set([
  'response_hours',
  'handling_hours',
  'tat_hours',
  'early_arrival_warn_minutes',
]);

export type LevelModalTarget =
  | { kind: 'create'; openSeq: number; scope: number }
  | { kind: 'edit'; levelId: number; openSeq: number; scope: number };

export type LevelFormSubmitPayload =
  | { kind: 'create'; openSeq: number; input: CreateSlaLevelInput }
  | { kind: 'edit'; openSeq: number; id: number; base: SlaLevelDto; input: UpdateSlaLevelInput };

export interface LevelFormModalProps {
  target: LevelModalTarget;
  settledLevel: SlaLevelDto | undefined;
  baseStatus: 'ready' | 'loading' | 'unavailable';
  isSubmitting: boolean;
  submitError: unknown;
  staleDetectedSeq: number;
  onLoadLatest: () => Promise<SlaLevelDto | null>;
  onRetryBase: () => void;
  onClose: () => void;
  onSubmit: (payload: LevelFormSubmitPayload) => void;
}

interface EditFormState {
  draft: LevelDraft;
  base: SlaLevelDto;
}

interface StaleLevelState {
  phase: StalePhase;
  latest: SlaLevelDto | null;
  oldBaseDraft: LevelDraft | null;
  mineDraft: LevelDraft | null;
}

function applyLevelFieldFromSource(
  draft: LevelDraft,
  source: LevelDraft,
  path: string,
): LevelDraft {
  if (path === 'name') {
    return { ...draft, name: source.name };
  }
  if (path === 'active') {
    return { ...draft, active: source.active };
  }
  const [branch, field] = path.split('.') as [
    'without_part' | 'with_part',
    keyof CommitmentDraft | undefined,
  ];
  if ((branch === 'without_part' || branch === 'with_part') && field !== undefined) {
    return {
      ...draft,
      [branch]: {
        ...draft[branch],
        [field]: source[branch][field],
      },
    };
  }
  return draft;
}

function mapLevelSubmitError(
  t: TFunction,
  error: unknown,
  sentCommitments: readonly SlaCommitmentInput[],
): { fieldErrors: Record<string, string>; general: string | null } {
  if (error === null || error === undefined) {
    return { fieldErrors: {}, general: null };
  }
  if (error instanceof ApiRequestError) {
    if (error.status === 409 && error.code === 'CONFLICT' && error.details?.['field'] === 'name') {
      return {
        fieldErrors: { name: t('sla:levels.errors.duplicateName') },
        general: null,
      };
    }

    const fieldErrors: Record<string, string> = {};
    const translated = translateApiError(t, error);
    const directField = error.details?.['field'];
    if (directField === 'name' || directField === 'active') {
      fieldErrors[directField] = translated;
    }

    const issues = error.details?.['issues'];
    if (Array.isArray(issues)) {
      for (const issue of issues) {
        if (typeof issue !== 'object' || issue === null) {
          continue;
        }
        const path = (issue as Record<string, unknown>)['path'];
        if (!Array.isArray(path) || path.length === 0) {
          continue;
        }
        const firstSeg: unknown = path[0];
        if (path.length === 1 && (firstSeg === 'name' || firstSeg === 'active')) {
          if (!Object.hasOwn(fieldErrors, firstSeg)) {
            fieldErrors[firstSeg] = translated;
          }
          continue;
        }
        if (
          path.length === 3 &&
          path[0] === 'commitments' &&
          typeof path[1] === 'number' &&
          Number.isInteger(path[1]) &&
          path[1] >= 0 &&
          typeof path[2] === 'string' &&
          COMMITMENT_FIELD_SET.has(path[2])
        ) {
          const sent = sentCommitments[path[1]];
          if (sent !== undefined) {
            const branch = sent.with_part ? 'with_part' : 'without_part';
            const mappedKey = `${branch}.${path[2]}`;
            if (!Object.hasOwn(fieldErrors, mappedKey)) {
              fieldErrors[mappedKey] = translated;
            }
          }
        }
      }
    }

    if (Object.keys(fieldErrors).length > 0) {
      return { fieldErrors, general: null };
    }
    return { fieldErrors: {}, general: translated };
  }

  return { fieldErrors: {}, general: translateApiError(t, error) };
}

export function LevelFormModal({
  target,
  settledLevel,
  baseStatus,
  isSubmitting,
  submitError,
  staleDetectedSeq,
  onLoadLatest,
  onRetryBase,
  onClose,
  onSubmit,
}: LevelFormModalProps) {
  const { t } = useTranslation(['sla', 'common', 'errors']);
  const isEdit = target.kind === 'edit';
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [createName, setCreateName] = useState('');
  const [createActive, setCreateActive] = useState(true);
  const [editForm, setEditForm] = useState<EditFormState | null>(null);
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({});
  const [sentCommitments, setSentCommitments] = useState<readonly SlaCommitmentInput[]>([]);
  const [dismissedError, setDismissedError] = useState<unknown>(null);
  const [handledStaleSeq, setHandledStaleSeq] = useState(staleDetectedSeq);
  const [staleState, setStaleState] = useState<StaleLevelState | null>(null);

  // Chốt bản gốc đúng một lần khi bản đã ổn định, không ghi đè khi tải nền.
  if (isEdit && editForm === null && baseStatus === 'ready' && settledLevel !== undefined) {
    setEditForm({ draft: draftFromLevel(settledLevel), base: settledLevel });
  }

  if (isEdit && staleDetectedSeq > handledStaleSeq) {
    setHandledStaleSeq(staleDetectedSeq);
    setStaleState({
      phase: { kind: 'detected' },
      latest: null,
      oldBaseDraft: null,
      mineDraft: null,
    });
  }

  const stalePhase = staleState?.phase ?? null;
  const inputsReadOnly = isSubmitting || isStalePhaseReadOnly(stalePhase);
  const staleBlocksSave = isStalePhaseBlockingSave(stalePhase);

  const serverMapped = useMemo<{
    fieldErrors: Record<string, string>;
    general: string | null;
  }>(() => {
    if (submitError === null || submitError === undefined || submitError === dismissedError) {
      return { fieldErrors: {}, general: null };
    }
    return mapLevelSubmitError(t, submitError, sentCommitments);
  }, [t, submitError, dismissedError, sentCommitments]);

  const fieldError = (key: string): string | undefined => {
    const clientKey = clientErrors[key];
    if (clientKey !== undefined) {
      return t(`sla:${clientKey}`);
    }
    return serverMapped.fieldErrors[key];
  };

  const clearFieldError = (key: string) => {
    if (Object.hasOwn(clientErrors, key)) {
      setClientErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    if (submitError !== null && submitError !== dismissedError) {
      setDismissedError(submitError);
    }
  };

  const liveEditBuild = useMemo(() => {
    if (!isEdit || editForm === null) {
      return null;
    }
    return buildLevelUpdate(editForm.draft, editForm.base);
  }, [isEdit, editForm]);

  const editUnchanged = liveEditBuild !== null && liveEditBuild.ok && !liveEditBuild.changed;

  const submitDisabled =
    baseStatus !== 'ready' || (isEdit && (editForm === null || staleBlocksSave || editUnchanged));

  const handleLoadLatest = async () => {
    if (!isEdit || editForm === null) {
      return;
    }
    loadSeqRef.current += 1;
    const seq = loadSeqRef.current;
    setStaleState((prev) => ({
      phase: { kind: 'loading' },
      latest: prev?.latest ?? null,
      oldBaseDraft: prev?.oldBaseDraft ?? null,
      mineDraft: prev?.mineDraft ?? null,
    }));
    try {
      const latest = await onLoadLatest();
      if (!mountedRef.current || loadSeqRef.current !== seq) {
        return;
      }
      if (latest === null) {
        setStaleState({
          phase: { kind: 'missing' },
          latest: null,
          oldBaseDraft: null,
          mineDraft: null,
        });
        return;
      }
      setStaleState({
        phase: { kind: 'loaded' },
        latest,
        oldBaseDraft: draftFromLevel(editForm.base),
        mineDraft: editForm.draft,
      });
    } catch {
      if (!mountedRef.current || loadSeqRef.current !== seq) {
        return;
      }
      setStaleState({
        phase: { kind: 'load_error' },
        latest: null,
        oldBaseDraft: null,
        mineDraft: null,
      });
    }
  };

  const handleMergeLatest = () => {
    if (
      !staleState ||
      staleState.latest === null ||
      staleState.oldBaseDraft === null ||
      staleState.mineDraft === null
    ) {
      return;
    }
    const newBaseDraft = draftFromLevel(staleState.latest);
    const merged = mergeLevelDraft(staleState.mineDraft, staleState.oldBaseDraft, newBaseDraft);
    setEditForm({ draft: merged.merged, base: staleState.latest });
    setClientErrors({});
    setDismissedError(submitError);
    if (merged.conflicts.length === 0) {
      setStaleState(null);
    } else {
      setStaleState({
        ...staleState,
        phase: { kind: 'resolving', conflicts: merged.conflicts, choices: {} },
      });
    }
  };

  const handleDiscardChanges = () => {
    if (!staleState || staleState.latest === null) {
      return;
    }
    setEditForm({ draft: draftFromLevel(staleState.latest), base: staleState.latest });
    setClientErrors({});
    setDismissedError(submitError);
    setStaleState(null);
  };

  const handleResolveConflict = (path: string, choice: StaleResolutionChoice) => {
    if (
      isSubmitting ||
      !staleState ||
      staleState.phase.kind !== 'resolving' ||
      staleState.latest === null ||
      staleState.mineDraft === null ||
      editForm === null
    ) {
      return;
    }
    const source = choice === 'mine' ? staleState.mineDraft : draftFromLevel(staleState.latest);
    setEditForm((prev) =>
      prev ? { ...prev, draft: applyLevelFieldFromSource(prev.draft, source, path) } : prev,
    );
    setStaleState((prev) => {
      if (!prev || prev.phase.kind !== 'resolving') {
        return prev;
      }
      return {
        ...prev,
        phase: {
          ...prev.phase,
          choices: { ...prev.phase.choices, [path]: choice },
        },
      };
    });
  };

  const handleFormSubmit = () => {
    if (!isEdit) {
      const built = buildLevelCreate(createName, createActive);
      if (!built.ok) {
        setClientErrors(built.errors);
        return;
      }
      setClientErrors({});
      setSentCommitments([]);
      onSubmit({ kind: 'create', openSeq: target.openSeq, input: built.input });
      return;
    }

    if (editForm === null || staleBlocksSave) {
      return;
    }
    const built = buildLevelUpdate(editForm.draft, editForm.base);
    if (!built.ok) {
      setClientErrors(built.errors);
      return;
    }
    if (!built.changed) {
      return;
    }
    setClientErrors({});
    setSentCommitments(built.input.commitments ?? []);
    onSubmit({
      kind: 'edit',
      openSeq: target.openSeq,
      id: editForm.base.id,
      base: editForm.base,
      input: built.input,
    });
  };

  const updateBranchField = (
    branch: 'without_part' | 'with_part',
    field: keyof CommitmentDraft,
    value: string,
  ) => {
    clearFieldError(`${branch}.${field}`);
    setEditForm((prev) =>
      prev
        ? {
            ...prev,
            draft: {
              ...prev.draft,
              [branch]: { ...prev.draft[branch], [field]: value },
            },
          }
        : prev,
    );
  };

  const renderBranchSection = (branch: 'without_part' | 'with_part', title: string) => {
    if (editForm === null) {
      return null;
    }
    const draftBranch = editForm.draft[branch];
    return (
      <Card
        style={{
          backgroundColor: tokens.colors.background,
          borderColor: tokens.colors.border,
        }}
      >
        <Stack gap="sm" style={{ minWidth: 0 }}>
          <Text size="sm" fw={tokens.typography['label-md'].fontWeight}>
            {title}
          </Text>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <TextInput
              label={t('sla:levels.modal.responseHours')}
              placeholder={t('sla:levels.modal.hoursPlaceholder')}
              inputMode="decimal"
              value={draftBranch.response_hours}
              readOnly={inputsReadOnly}
              error={fieldError(`${branch}.response_hours`)}
              classNames={{ input: 'vpm-touch-input' }}
              styles={INPUT_STYLES}
              data-testid={`sla-${branch}-response_hours`}
              onChange={(e) => updateBranchField(branch, 'response_hours', e.currentTarget.value)}
            />
            <TextInput
              label={t('sla:levels.modal.handlingHours')}
              placeholder={t('sla:levels.modal.hoursPlaceholder')}
              inputMode="decimal"
              value={draftBranch.handling_hours}
              readOnly={inputsReadOnly}
              error={fieldError(`${branch}.handling_hours`)}
              classNames={{ input: 'vpm-touch-input' }}
              styles={INPUT_STYLES}
              data-testid={`sla-${branch}-handling_hours`}
              onChange={(e) => updateBranchField(branch, 'handling_hours', e.currentTarget.value)}
            />
            <TextInput
              label={t('sla:levels.modal.tatHours')}
              placeholder={t('sla:levels.modal.hoursPlaceholder')}
              inputMode="decimal"
              value={draftBranch.tat_hours}
              readOnly={inputsReadOnly}
              error={fieldError(`${branch}.tat_hours`)}
              classNames={{ input: 'vpm-touch-input' }}
              styles={INPUT_STYLES}
              data-testid={`sla-${branch}-tat_hours`}
              onChange={(e) => updateBranchField(branch, 'tat_hours', e.currentTarget.value)}
            />
            <TextInput
              label={t('sla:levels.modal.earlyArrivalWarnMinutes')}
              placeholder={t('sla:levels.modal.minutesPlaceholder')}
              inputMode="numeric"
              value={draftBranch.early_arrival_warn_minutes}
              readOnly={inputsReadOnly}
              error={fieldError(`${branch}.early_arrival_warn_minutes`)}
              classNames={{ input: 'vpm-touch-input' }}
              styles={INPUT_STYLES}
              data-testid={`sla-${branch}-early_arrival_warn_minutes`}
              onChange={(e) =>
                updateBranchField(branch, 'early_arrival_warn_minutes', e.currentTarget.value)
              }
            />
          </SimpleGrid>
        </Stack>
      </Card>
    );
  };

  const renderReloadAlert = (message: string) => (
    <AdminAlert
      variant="warning"
      action={
        <Button
          type="button"
          variant="default"
          className="vpm-touch-control"
          data-testid="sla-level-retry-base"
          onClick={onRetryBase}
        >
          {t('common:retry')}
        </Button>
      }
    >
      {message}
    </AdminAlert>
  );

  return (
    <FormModalShell
      opened
      title={isEdit ? t('sla:levels.modal.editTitle') : t('sla:levels.modal.createTitle')}
      isSubmitting={isSubmitting}
      submitLabel={t('sla:levels.actions.save')}
      cancelLabel={t('sla:levels.actions.cancel')}
      submitDisabled={submitDisabled}
      generalError={serverMapped.general}
      size={isEdit ? 'lg' : 'md'}
      onClose={onClose}
      onSubmit={handleFormSubmit}
    >
      {!isEdit ? (
        <Stack gap="md">
          {baseStatus === 'unavailable'
            ? renderReloadAlert(t('sla:levels.modal.listUnavailable'))
            : null}
          <TextInput
            label={t('sla:levels.modal.name')}
            placeholder={t('sla:levels.modal.namePlaceholder')}
            withAsterisk
            maxLength={200}
            value={createName}
            readOnly={isSubmitting}
            error={fieldError('name')}
            classNames={{ input: 'vpm-touch-input' }}
            styles={INPUT_STYLES}
            data-testid="sla-level-name"
            onChange={(e) => {
              clearFieldError('name');
              setCreateName(e.currentTarget.value);
            }}
          />
          <Checkbox
            label={t('sla:levels.modal.active')}
            checked={createActive}
            disabled={isSubmitting}
            styles={CHECKBOX_STYLES}
            data-testid="sla-level-active"
            onChange={(e) => setCreateActive(e.currentTarget.checked)}
          />
        </Stack>
      ) : editForm === null ? (
        baseStatus === 'loading' ? (
          <LoadingState rows={4} />
        ) : (
          <AdminAlert
            variant="danger"
            action={
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                data-testid="sla-level-retry-base"
                onClick={onRetryBase}
              >
                {t('common:retry')}
              </Button>
            }
          >
            {t('sla:levels.modal.baseUnavailable')}
          </AdminAlert>
        )
      ) : (
        <Stack gap="md">
          {stalePhase !== null ? (
            <StaleVersionPanel
              phase={stalePhase}
              disabled={isSubmitting}
              onLoadLatest={() => void handleLoadLatest()}
              onMerge={handleMergeLatest}
              onDiscard={handleDiscardChanges}
              onResolveConflict={handleResolveConflict}
            />
          ) : null}
          {baseStatus === 'unavailable' && (stalePhase === null || stalePhase.kind === 'resolving')
            ? renderReloadAlert(t('sla:levels.modal.baseUnavailable'))
            : null}

          <Text size="sm" c={tokens.colors.muted}>
            {t('sla:levels.ticketUnaffectedNote')}
          </Text>

          <TextInput
            label={t('sla:levels.modal.name')}
            placeholder={t('sla:levels.modal.namePlaceholder')}
            withAsterisk
            maxLength={200}
            value={editForm.draft.name}
            readOnly={inputsReadOnly}
            error={fieldError('name')}
            classNames={{ input: 'vpm-touch-input' }}
            styles={INPUT_STYLES}
            data-testid="sla-level-name"
            onChange={(e) => {
              clearFieldError('name');
              const val = e.currentTarget.value;
              setEditForm((prev) =>
                prev ? { ...prev, draft: { ...prev.draft, name: val } } : prev,
              );
            }}
          />

          <Checkbox
            label={t('sla:levels.modal.active')}
            checked={editForm.draft.active}
            disabled={inputsReadOnly}
            styles={CHECKBOX_STYLES}
            data-testid="sla-level-active"
            onChange={(e) => {
              clearFieldError('active');
              const checked = e.currentTarget.checked;
              setEditForm((prev) =>
                prev ? { ...prev, draft: { ...prev.draft, active: checked } } : prev,
              );
            }}
          />

          {!editForm.draft.active ? (
            <AdminAlert variant="warning">{t('sla:levels.inactiveAssignNote')}</AdminAlert>
          ) : null}

          {renderBranchSection('without_part', t('sla:levels.modal.withoutPartTitle'))}
          {renderBranchSection('with_part', t('sla:levels.modal.withPartTitle'))}
        </Stack>
      )}
    </FormModalShell>
  );
}
