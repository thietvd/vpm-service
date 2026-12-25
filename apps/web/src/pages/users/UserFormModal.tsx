import { Button, Checkbox, Select, Stack, Text, TextInput } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type {
  CreateUserInput,
  RoleDto,
  StationDto,
  TeamDto,
  UpdateUserInput,
  UserDto,
} from '@vpm/shared';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { LanguagePicker } from '../../components/LanguagePicker';
import { LoadingState } from '../../components/LoadingState';
import { mapApiErrorToForm } from '../../i18n/form-errors';
import { customersKeys, useListBranches } from '../../queries/customers';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { CheckboxPicker, type CheckboxPickerOption } from './CheckboxPicker';
import { CustomerField } from './CustomerField';
import { SourceError } from './SourceError';
import { toSourceState, useDeniedQuery, type SourceState } from './useDeniedQuery';
import {
  buildCreateInput,
  buildUpdateInput,
  changeCustomer,
  draftFromUser,
  effectiveAllStations,
  emptyUserDraft,
  isSignerDraft,
  roleLock,
  USER_ERROR_CODE_TO_FIELD,
  validateUserDraft,
  type CallerAccess,
  type UserDraft,
  type UserFormField,
} from './user-form';
import { missingPermissionText, roleCodeLabel, roleDisplayName } from './user-helpers';

const NO_TEAM = 'NONE';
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

export type UserModalTarget =
  | { kind: 'create'; openSeq: number; scope: number }
  | { kind: 'edit'; userId: number; openSeq: number; scope: number };

export type UserFormSubmitPayload =
  | { kind: 'create'; openSeq: number; input: CreateUserInput }
  | { kind: 'edit'; openSeq: number; id: number; base: UserDto; input: UpdateUserInput };

/** Nguồn chọn dùng chung với màn danh sách, để chỉ một nơi quyết định khi bị từ chối. */
export interface UserSources {
  roles: SourceState<RoleDto[]>;
  stations: SourceState<StationDto[]>;
  teams: SourceState<TeamDto[]>;
}

export interface UserFormModalProps {
  target: UserModalTarget;
  /** Bản gốc đã tải xong của đúng người đang sửa. Hộp chỉ lấy một lần để dựng nháp. */
  settledUser: UserDto | undefined;
  baseStatus: 'ready' | 'loading' | 'unavailable';
  /** Bản gốc của nháp đã khác bản mới nhất. Không tự ghép, chờ người dùng tải bản mới. */
  hasConflict: boolean;
  sources: UserSources;
  sourcesEnabled: boolean;
  isSubmitting: boolean;
  submitError: unknown;
  onRetryBase: () => void;
  onLatestLoaded: () => void;
  onClose: () => void;
  onSubmit: (payload: UserFormSubmitPayload) => void;
}

/** Đổi giữa người ký và người nội bộ thì lỗi của các ô liên kết cũ không còn đúng. */
const LINK_FIELDS: readonly UserFormField[] = [
  'customer_id',
  'branch_ids',
  'all_stations',
  'station_ids',
  'team_id',
];

interface FormState {
  draft: UserDraft;
  base: UserDto | null;
}

export function UserFormModal({
  target,
  settledUser,
  baseStatus,
  hasConflict,
  sources,
  sourcesEnabled,
  isSubmitting,
  submitError,
  onRetryBase,
  onLatestLoaded,
  onClose,
  onSubmit,
}: UserFormModalProps) {
  const { t, i18n } = useTranslation(['users', 'common', 'errors']);
  const language = i18n.language;
  const { me, can } = useSession();
  const isEdit = target.kind === 'edit';

  const [form, setForm] = useState<FormState | null>(
    isEdit ? null : { draft: emptyUserDraft(), base: null },
  );
  const [clientErrors, setClientErrors] = useState<Partial<Record<UserFormField, string>>>({});
  const [dismissed, setDismissed] = useState<{ error: unknown; fields: readonly UserFormField[] }>({
    error: null,
    fields: [],
  });
  if (form === null && baseStatus === 'ready' && settledUser !== undefined) {
    setForm({ draft: draftFromUser(settledUser), base: settledUser });
  }

  const canManageRoles = can('role.manage');
  const canViewTeams = can('team.view') || can('team.manage');
  const canViewCustomers = can('customer.view');
  const hasAllStations = me?.stations.all === true;

  const draft = form?.draft ?? null;
  const base = form?.base ?? null;
  const signer = draft !== null && isSignerDraft(draft);

  const { roles, stations, teams } = sources;
  const branchCustomerId = signer ? draft.customerId : null;
  const branchesDenied = useDeniedQuery(
    customersKeys.listBranches(me?.id ?? null, branchCustomerId),
  );
  const branches = toSourceState(
    useListBranches(
      branchCustomerId,
      sourcesEnabled && canViewCustomers && branchesDenied.deniedError === null,
    ),
    branchesDenied,
  );

  const caller = useMemo<CallerAccess>(
    () => ({
      roles: me?.roles ?? [],
      permissions: me?.permissions ?? [],
      allStations: hasAllStations,
    }),
    [me, hasAllStations],
  );

  // Lỗi máy chủ của ô nào thì mất khi sửa ô đó. Lần gửi sau có đối tượng lỗi mới.
  const dismissedFields = dismissed.error === submitError ? dismissed.fields : [];
  const clearErrors = (fields: readonly UserFormField[]) => {
    setClientErrors((prev) => ({
      ...prev,
      ...Object.fromEntries(fields.map((field) => [field, undefined])),
    }));
    if (submitError !== null) {
      setDismissed({ error: submitError, fields: [...dismissedFields, ...fields] });
    }
  };

  const update = (patch: Partial<UserDraft>, ...fields: UserFormField[]) => {
    setForm((prev) => (prev ? { ...prev, draft: { ...prev.draft, ...patch } } : prev));
    clearErrors(fields);
  };

  const changeRoles = (value: UserDraft, roleCodes: string[]) => {
    const flips = isSignerDraft({ ...value, roleCodes }) !== isSignerDraft(value);
    update({ roleCodes }, 'role_codes', ...(flips ? LINK_FIELDS : []));
  };

  const loadLatest = () => {
    if (settledUser === undefined) {
      return;
    }
    setForm({ draft: draftFromUser(settledUser), base: settledUser });
    setClientErrors({});
    onLatestLoaded();
  };

  const visibleFields: UserFormField[] = [
    ...(isEdit ? [] : (['username'] as const)),
    'full_name',
    'email',
    'phone',
    'locale',
    'role_codes',
    ...(signer
      ? (['customer_id', 'branch_ids'] as const)
      : (['all_stations', 'station_ids', 'team_id'] as const)),
    ...(isEdit ? (['locked'] as const) : []),
  ];
  const serverErrors =
    submitError !== null && submitError !== undefined
      ? mapApiErrorToForm(t, submitError, {
          fields: visibleFields,
          codeToField: USER_ERROR_CODE_TO_FIELD,
        })
      : { fieldErrors: {} as Record<string, string>, general: null };
  const codeField =
    submitError instanceof ApiRequestError ? USER_ERROR_CODE_TO_FIELD[submitError.code] : undefined;
  const generalError =
    codeField !== undefined && dismissedFields.includes(codeField) ? null : serverErrors.general;
  const errorOf = (field: UserFormField): string | null => {
    const key = clientErrors[field];
    if (key) {
      return t(key);
    }
    return dismissedFields.includes(field) ? null : (serverErrors.fieldErrors[field] ?? null);
  };

  const handleSubmit = () => {
    if (draft === null) {
      return;
    }
    const errors = validateUserDraft(draft, {
      mode: target.kind,
      canManageRoles,
      ...(base ? { base } : {}),
    });
    setClientErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }
    if (target.kind === 'create') {
      onSubmit({ kind: 'create', openSeq: target.openSeq, input: buildCreateInput(draft) });
    } else if (base !== null) {
      onSubmit({
        kind: 'edit',
        openSeq: target.openSeq,
        id: target.userId,
        base,
        input: buildUpdateInput(draft, base),
      });
    }
  };

  const renderRetry = (source: string, onRetry: () => void) => (
    <SourceError testId={`source-error-${source}`} onRetry={onRetry}>
      {t('users:users.form.sourceLoadError')}
    </SourceError>
  );

  const renderRoles = (value: UserDraft) => {
    // Không có danh sách thì hiện đúng các vai trò đang giữ và khóa cả ô.
    const options: CheckboxPickerOption<string>[] = roles.data
      ? roles.data.map((role) => {
          const lock = roleLock(role, base, caller);
          return {
            value: role.code,
            label: roleDisplayName(role, language),
            ...(lock
              ? {
                  lockedReason:
                    lock.kind === 'missing_permission'
                      ? missingPermissionText(t, lock.permission)
                      : t('users:users.form.roleNotAssignable'),
                }
              : {}),
          };
        })
      : value.roleCodes.map((code) => ({
          value: code,
          label: roleCodeLabel(t, code, undefined, language),
        }));
    return (
      <>
        <CheckboxPicker
          label={t('users:users.form.roles')}
          description={
            !canManageRoles
              ? missingPermissionText(t, 'role.manage')
              : roles.isPending
                ? t('users:users.form.sourceLoading')
                : t('users:users.form.rolesHint')
          }
          options={options}
          value={value.roleCodes}
          disabled={isSubmitting || !canManageRoles || !roles.isReady}
          error={errorOf('role_codes')}
          data-testid="user-roles"
          onChange={(roleCodes) => changeRoles(value, roleCodes)}
        />
        {roles.isFailed ? renderRetry('roles', roles.retry) : null}
      </>
    );
  };

  const renderInternal = (value: UserDraft) => {
    const isAdmin = value.roleCodes.includes('ADMIN');
    const allStations = effectiveAllStations(value);
    const stationItems = stations.data ?? [];
    const stationName = new Map(stationItems.map((station) => [station.id, station.name]));
    const teamItems = teams.data ?? [];
    const teamOptions = [
      { value: NO_TEAM, label: t('users:users.form.teamNone') },
      ...teamItems.map((team) => ({
        value: String(team.id),
        label: t('users:users.form.teamOption', {
          name: team.name,
          station: stationName.get(team.station_id) ?? t('users:emptyValue'),
        }),
      })),
    ];
    if (value.teamId !== null && !teamItems.some((team) => team.id === value.teamId)) {
      teamOptions.push({
        value: String(value.teamId),
        label: t('users:users.form.teamOutside'),
      });
    }
    return (
      <>
        <Checkbox
          label={t('users:users.form.allStations')}
          description={
            isAdmin
              ? t('users:users.form.allStationsAdmin')
              : hasAllStations
                ? undefined
                : t('users:users.form.allStationsLocked')
          }
          checked={allStations}
          disabled={isSubmitting || isAdmin || !hasAllStations}
          error={errorOf('all_stations')}
          styles={CHECKBOX_STYLES}
          onChange={(event) =>
            update({ allStations: event.currentTarget.checked }, 'all_stations', 'station_ids')
          }
        />
        <CheckboxPicker
          label={t('users:users.form.stations')}
          description={
            stations.isPending
              ? t('users:users.form.sourceLoading')
              : t('users:users.form.stationsHint')
          }
          options={stationItems.map((station) => ({ value: station.id, label: station.name }))}
          value={value.stationIds}
          disabled={isSubmitting || allStations || !stations.isReady}
          error={errorOf('station_ids')}
          data-testid="user-stations"
          onChange={(stationIds) => update({ stationIds }, 'station_ids')}
        />
        {stations.isFailed ? renderRetry('stations', stations.retry) : null}
        <Select
          label={t('users:users.form.team')}
          description={
            !canViewTeams
              ? missingPermissionText(t, 'team.view')
              : teams.isPending
                ? t('users:users.form.sourceLoading')
                : undefined
          }
          data={teamOptions}
          value={value.teamId === null ? NO_TEAM : String(value.teamId)}
          allowDeselect={false}
          searchable={teamOptions.length > 8}
          disabled={isSubmitting || !canViewTeams || !teams.isReady}
          error={errorOf('team_id')}
          classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
          styles={INPUT_STYLES}
          onChange={(next) =>
            update({ teamId: next === null || next === NO_TEAM ? null : Number(next) }, 'team_id')
          }
        />
        {teams.isFailed ? renderRetry('teams', teams.retry) : null}
      </>
    );
  };

  const renderSigner = (value: UserDraft) => (
    <>
      <CustomerField
        value={value.customerId}
        canView={canViewCustomers}
        sourcesEnabled={sourcesEnabled}
        disabled={isSubmitting}
        error={errorOf('customer_id')}
        onChange={(customerId) => {
          setForm((prev) =>
            prev ? { ...prev, draft: changeCustomer(prev.draft, customerId) } : prev,
          );
          clearErrors(['customer_id', 'branch_ids']);
        }}
      />
      <CheckboxPicker
        label={t('users:users.form.branches')}
        description={
          !canViewCustomers
            ? missingPermissionText(t, 'customer.view')
            : value.customerId === null
              ? t('users:users.form.branchesSelectCustomerFirst')
              : branches.isPending
                ? t('users:users.form.sourceLoading')
                : t('users:users.form.branchesHint')
        }
        options={(branches.data ?? []).map((branch) => ({
          value: branch.id,
          label: branch.name,
        }))}
        value={value.branchIds}
        disabled={isSubmitting || !canViewCustomers || !branches.isReady}
        error={errorOf('branch_ids')}
        data-testid="user-branches"
        onChange={(branchIds) => update({ branchIds }, 'branch_ids')}
      />
      {branches.isFailed ? renderRetry('branches', branches.retry) : null}
    </>
  );

  const renderText = (field: 'username' | 'full_name' | 'email' | 'phone', value: UserDraft) => (
    <TextInput
      label={t(`users:users.form.${field}`)}
      withAsterisk={field === 'username' || field === 'full_name'}
      value={value[field]}
      disabled={isSubmitting}
      error={errorOf(field)}
      autoComplete="off"
      {...(field === 'email' ? { inputMode: 'email' as const } : {})}
      {...(field === 'phone' ? { inputMode: 'tel' as const } : {})}
      classNames={{ input: 'vpm-touch-input' }}
      styles={INPUT_STYLES}
      onChange={(event) => update({ [field]: event.currentTarget.value }, field)}
    />
  );

  const baseUnavailable = isEdit && baseStatus === 'unavailable';

  return (
    <FormModalShell
      opened
      title={isEdit ? t('users:users.form.editTitle') : t('users:users.form.createTitle')}
      isSubmitting={isSubmitting}
      submitLabel={isSubmitting ? t('users:users.actions.saving') : t('users:users.actions.save')}
      cancelLabel={t('users:users.actions.cancel')}
      submitDisabled={draft === null || (isEdit && (baseStatus !== 'ready' || hasConflict))}
      generalError={generalError}
      notice={
        hasConflict ? (
          <AdminAlert
            variant="warning"
            action={
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                disabled={settledUser === undefined}
                onClick={loadLatest}
              >
                {t('users:users.actions.loadLatest')}
              </Button>
            }
          >
            {t('users:users.form.conflict')}
          </AdminAlert>
        ) : null
      }
      size="lg"
      onClose={onClose}
      onSubmit={handleSubmit}
    >
      {baseUnavailable ? (
        <AdminAlert
          variant="warning"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={onRetryBase}
            >
              {t('users:users.actions.retryReload')}
            </Button>
          }
        >
          {t('users:users.form.baseNotReady')}
        </AdminAlert>
      ) : null}

      {draft === null ? (
        baseUnavailable ? null : (
          <Stack gap="xs">
            <Text size="sm" c={tokens.colors.muted}>
              {t('users:users.form.loadingBase')}
            </Text>
            <LoadingState rows={6} />
          </Stack>
        )
      ) : (
        <>
          {isEdit ? (
            <Text size="sm" c={tokens.colors.muted} style={{ overflowWrap: 'anywhere' }}>
              {t('users:users.form.username')}: {draft.username}
            </Text>
          ) : (
            renderText('username', draft)
          )}
          {renderText('full_name', draft)}
          {renderText('email', draft)}
          {renderText('phone', draft)}
          <Stack gap="xs">
            <Text size="sm" fw={tokens.typography['label-md'].fontWeight}>
              {t('users:users.form.locale')}
            </Text>
            <LanguagePicker
              value={draft.locale}
              onChange={(locale) => update({ locale }, 'locale')}
            />
          </Stack>
          {renderRoles(draft)}
          {signer ? renderSigner(draft) : renderInternal(draft)}
          {isEdit ? (
            <Checkbox
              label={t('users:users.form.locked')}
              description={t('users:users.form.lockedHint')}
              checked={draft.locked}
              disabled={isSubmitting}
              error={errorOf('locked')}
              styles={CHECKBOX_STYLES}
              onChange={(event) => update({ locked: event.currentTarget.checked }, 'locked')}
            />
          ) : null}
        </>
      )}
    </FormModalShell>
  );
}
