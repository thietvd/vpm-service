import { Button, Text, TextInput } from '@mantine/core';
import {
  PERMISSIONS,
  type CreateRoleInput,
  type Permission,
  type RoleDto,
  type UpdateRoleInput,
} from '@vpm/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { mapApiErrorToForm } from '../../i18n/form-errors';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { CheckboxPicker } from './CheckboxPicker';
import {
  buildRoleCreateInput,
  buildRoleUpdateInput,
  draftFromRole,
  emptyRoleDraft,
  isPermissionLocked,
  SIGNER_ROLE_CODE,
  validateRoleDraft,
  type RoleDraft,
  type RoleFormField,
} from './role-form';
import type { LatestRecord } from './useLatestRecord';

const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

/** `base` là dòng đang hiện lúc bấm Sửa. Hộp chốt một lần, GET nền không thay. */
export type RoleModalTarget =
  | { kind: 'create'; openSeq: number; scope: number }
  | { kind: 'edit'; base: RoleDto; openSeq: number; scope: number };

export type RoleFormSubmitPayload =
  | { kind: 'create'; openSeq: number; input: CreateRoleInput }
  | { kind: 'edit'; openSeq: number; id: number; code: string; input: UpdateRoleInput };

export interface RoleFormModalProps {
  target: RoleModalTarget;
  /** Máy chủ đã báo lệch phiên bản. Không tự ghép, chờ người dùng tải bản mới. */
  hasConflict: boolean;
  latest: LatestRecord<RoleDto> & { reload: () => void };
  isSubmitting: boolean;
  submitError: unknown;
  onLatestLoaded: () => void;
  onClose: () => void;
  onSubmit: (payload: RoleFormSubmitPayload) => void;
}

interface FormState {
  draft: RoleDraft;
  base: RoleDto | null;
}

export function RoleFormModal({
  target,
  hasConflict,
  latest,
  isSubmitting,
  submitError,
  onLatestLoaded,
  onClose,
  onSubmit,
}: RoleFormModalProps) {
  const { t } = useTranslation(['users', 'common', 'errors']);
  const { me } = useSession();
  const isEdit = target.kind === 'edit';

  const [form, setForm] = useState<FormState>(() =>
    target.kind === 'edit'
      ? { draft: draftFromRole(target.base), base: target.base }
      : { draft: emptyRoleDraft(), base: null },
  );
  const [clientErrors, setClientErrors] = useState<Partial<Record<RoleFormField, string>>>({});
  const [dismissed, setDismissed] = useState<{ error: unknown; fields: readonly RoleFormField[] }>({
    error: null,
    fields: [],
  });

  const { draft, base } = form;
  const isSigner = base?.code === SIGNER_ROLE_CODE;
  const callerPermissions = me?.permissions ?? [];

  // Lỗi máy chủ của ô nào thì mất khi sửa ô đó. Lần gửi sau có đối tượng lỗi mới.
  const dismissedFields = dismissed.error === submitError ? dismissed.fields : [];
  const visibleFields: RoleFormField[] = isEdit
    ? ['name_vi', 'name_en']
    : ['code', 'name_vi', 'name_en'];
  const serverErrors =
    submitError !== null && submitError !== undefined
      ? mapApiErrorToForm(t, submitError, { fields: visibleFields })
      : { fieldErrors: {} as Record<string, string>, general: null };
  const errorOf = (field: RoleFormField): string | null => {
    const key = clientErrors[field];
    if (key) {
      return t(key);
    }
    return dismissedFields.includes(field) ? null : (serverErrors.fieldErrors[field] ?? null);
  };

  const changeText = (field: RoleFormField, value: string) => {
    setForm((prev) => ({ ...prev, draft: { ...prev.draft, [field]: value } }));
    setClientErrors((prev) => ({ ...prev, [field]: undefined }));
    if (submitError !== null) {
      setDismissed({ error: submitError, fields: [...dismissedFields, field] });
    }
  };

  const changePermissions = (permissions: Permission[]) => {
    setForm((prev) => ({ ...prev, draft: { ...prev.draft, permissions } }));
  };

  const loadLatest = () => {
    if (latest.status !== 'ready') {
      return;
    }
    setForm({ draft: draftFromRole(latest.record), base: latest.record });
    setClientErrors({});
    onLatestLoaded();
  };

  const handleSubmit = () => {
    const errors = validateRoleDraft(draft, target.kind);
    setClientErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }
    if (base === null) {
      onSubmit({ kind: 'create', openSeq: target.openSeq, input: buildRoleCreateInput(draft) });
      return;
    }
    onSubmit({
      kind: 'edit',
      openSeq: target.openSeq,
      id: base.id,
      code: base.code,
      input: buildRoleUpdateInput(draft, base),
    });
  };

  const renderText = (field: RoleFormField) => (
    <TextInput
      label={t(`users:roles.form.${field}`)}
      description={field === 'code' ? t('users:roles.form.codeHint') : undefined}
      withAsterisk
      value={draft[field]}
      disabled={isSubmitting}
      error={errorOf(field)}
      autoComplete="off"
      classNames={{ input: 'vpm-touch-input' }}
      styles={INPUT_STYLES}
      onChange={(event) => changeText(field, event.currentTarget.value)}
    />
  );

  const renderConflict = () => {
    if (latest.status === 'missing') {
      return <AdminAlert variant="warning">{t('users:roles.form.missing')}</AdminAlert>;
    }
    const isFailed = latest.status === 'failed';
    return (
      <AdminAlert
        variant="warning"
        action={
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            disabled={latest.status === 'loading'}
            onClick={isFailed ? latest.reload : loadLatest}
          >
            {isFailed ? t('users:users.actions.retryReload') : t('users:users.actions.loadLatest')}
          </Button>
        }
      >
        {t('users:roles.form.conflict')}
        {isFailed ? ` ${t('users:roles.form.latestFailed')}` : null}
      </AdminAlert>
    );
  };

  return (
    <FormModalShell
      opened
      title={isEdit ? t('users:roles.form.editTitle') : t('users:roles.form.createTitle')}
      isSubmitting={isSubmitting}
      submitLabel={isSubmitting ? t('users:users.actions.saving') : t('users:users.actions.save')}
      cancelLabel={
        hasConflict && latest.status === 'missing'
          ? t('common:close')
          : t('users:users.actions.cancel')
      }
      submitDisabled={hasConflict}
      generalError={serverErrors.general}
      notice={hasConflict ? renderConflict() : null}
      size="lg"
      onClose={onClose}
      onSubmit={handleSubmit}
    >
      {isEdit ? (
        <Text size="sm" c={tokens.colors.muted} style={{ overflowWrap: 'anywhere' }}>
          {t('users:roles.form.code')}: {draft.code}
        </Text>
      ) : (
        renderText('code')
      )}
      {renderText('name_vi')}
      {renderText('name_en')}
      <CheckboxPicker
        label={t('users:roles.form.permissions')}
        description={
          isSigner ? t('users:roles.form.signerPermissions') : t('users:roles.form.permissionsHint')
        }
        options={PERMISSIONS.map((permission) => ({
          value: permission,
          label: t(`users:permissions.${permission}`),
          ...(!isSigner && isPermissionLocked(permission, base, callerPermissions)
            ? { lockedReason: t('users:roles.form.permissionLocked') }
            : {}),
        }))}
        value={draft.permissions}
        disabled={isSubmitting || isSigner}
        data-testid="role-permissions"
        onChange={changePermissions}
      />
    </FormModalShell>
  );
}
