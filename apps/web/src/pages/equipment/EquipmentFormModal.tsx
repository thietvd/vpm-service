import {
  Box,
  Checkbox,
  Fieldset,
  PasswordInput,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import type {
  CatalogItemDto,
  CreateEquipmentInput,
  EquipmentDetailDto,
  UpdateEquipmentInput,
} from '@vpm/shared';
import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CustomerPicker } from '../../components/CustomerPicker';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { customersKeys, useListBranches } from '../../queries/customers';
import { orgKeys, useListStations } from '../../queries/org';
import { slaKeys, useListSlaLevels } from '../../queries/sla';
import { useSession } from '../../session/useSession';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { useFieldErrors } from '../customers/useFieldErrors';
import type { RecordModalTarget } from '../customers/useRecordModal';
import { ConflictAlert } from '../customers/WriteFeedback';
import { SourceError } from '../users/SourceError';
import { toSourceState, useDeniedQuery, type SourceState } from '../users/useDeniedQuery';
import type { LatestRecord } from '../users/useLatestRecord';
import { missingPermissionText } from '../users/user-helpers';
import { catalogLabel, withCurrentOption, type FilterOption } from './equipment-filters';
import {
  buildEquipmentCreate,
  buildEquipmentUpdate,
  changeCustomer,
  draftFromEquipment,
  emptyEquipmentDraft,
  EQUIPMENT_DATE_FIELDS,
  EQUIPMENT_FORM_FIELDS,
  validateEquipmentDraft,
  type BiosDraft,
  type EquipmentCatalogField,
  type EquipmentDateField,
  type EquipmentDraft,
  type EquipmentRefField,
  type EquipmentTextField,
} from './equipment-form';
import type { EquipmentCatalogs } from './useEquipmentCatalogs';

/** Ký tự "@" nằm ngoài `CATALOG_CODE_RE`, nên không mã danh mục nào trùng được với giá trị này. */
const NONE = '@none';
const SEARCHABLE_OVER = 8;
const INPUT_CLASS_NAMES = { input: 'vpm-touch-input' };
const SELECT_CLASS_NAMES = { input: 'vpm-touch-input', option: 'vpm-touch-control' };
const INPUT_FONT = { fontSize: tokens.typography['body-lg'].fontSize };
const INPUT_STYLES = { input: INPUT_FONT };
const PASSWORD_CLASS_NAMES = {
  input: 'vpm-touch-input',
  innerInput: 'vpm-touch-input',
  wrapper: 'vpm-touch-password-wrapper',
};
const PASSWORD_STYLES = { input: INPUT_FONT, innerInput: INPUT_FONT };
const SEGMENT_STYLES = {
  root: { minHeight: tokens.spacing['touch-target'] },
  label: {
    minHeight: tokens.spacing['touch-target'],
    minWidth: tokens.spacing['touch-target'],
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
};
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

/** Lỗi máy chủ không nêu `details.field`. */
const CODE_TO_FIELD: Readonly<Record<string, string>> = {
  SLA_LEVEL_INVALID: 'sla_level_id',
  BRANCH_NOT_OF_CUSTOMER: 'branch_id',
  CUSTOMER_NOT_FOUND: 'customer_id',
};
const TEXT_BY_CODE = { CONFLICT: 'equipment-form:errors.serialTaken' };

export type EquipmentFormSubmitPayload =
  | { kind: 'create'; openSeq: number; input: CreateEquipmentInput }
  | { kind: 'edit'; openSeq: number; id: number; input: UpdateEquipmentInput };

export interface EquipmentFormModalProps {
  target: RecordModalTarget<EquipmentDetailDto>;
  /** Danh mục do trang đọc rồi truyền xuống, có cả mục đã ngừng dùng. */
  catalogs: EquipmentCatalogs;
  os: SourceState<CatalogItemDto[]>;
  /** Khác `null` khi máy chủ đã báo lệch phiên bản. */
  conflict: (LatestRecord<EquipmentDetailDto> & { reload: () => void }) | null;
  isSubmitting: boolean;
  submitError: unknown;
  onLatestLoaded: () => void;
  onClose: () => void;
  onSubmit: (payload: EquipmentFormSubmitPayload) => void;
}

interface FormState {
  draft: EquipmentDraft;
  base: EquipmentDetailDto | null;
}

interface SourceSelectProps {
  label: string;
  value: string | null;
  source: Pick<SourceState<unknown>, 'isPending' | 'isReady' | 'isFailed' | 'retry'>;
  options: readonly FilterOption[];
  /** Nhãn của giá trị đang giữ khi nguồn không có nó. */
  currentLabel: string;
  /** Nhãn của lựa chọn để trống. Không có thì ô là bắt buộc. */
  emptyLabel?: string;
  /** Lý do ô chưa dùng được dù nguồn ra sao, vd thiếu quyền. Có thì không xét nguồn. */
  lockedReason?: string | undefined;
  searchable?: boolean;
  disabled: boolean;
  /** Nút thử lại không bị khóa theo ô, nên phải tự chặn. */
  canRetry: boolean;
  error: string | null;
  errorTestId: string;
  onChange: (value: string | null) => void;
}

/** Ô chọn lấy từ một nguồn. Nguồn chưa có hoặc lỗi thì khóa riêng ô này, vẫn giữ giá trị. */
function SourceSelect({
  label,
  value,
  source,
  options,
  currentLabel,
  emptyLabel,
  lockedReason,
  searchable = false,
  disabled,
  canRetry,
  error,
  errorTestId,
  onChange,
}: SourceSelectProps) {
  const { t } = useTranslation('equipment-form');
  const isUsable = lockedReason === undefined && source.isReady;
  const isRequired = emptyLabel === undefined;
  return (
    <Stack gap="xs" style={{ minWidth: 0 }}>
      <Select
        label={label}
        description={
          lockedReason ?? (source.isPending ? t('equipment-form:sourceLoading') : undefined)
        }
        withAsterisk={isRequired}
        data={withCurrentOption(
          [
            ...(isRequired ? [] : [{ value: NONE, label: emptyLabel }]),
            ...(isUsable ? options : []),
          ],
          value,
          currentLabel,
        )}
        value={value ?? (isRequired ? null : NONE)}
        allowDeselect={false}
        searchable={searchable}
        disabled={disabled || !isUsable}
        error={error}
        classNames={SELECT_CLASS_NAMES}
        styles={INPUT_STYLES}
        onChange={(next) => onChange(next === NONE ? null : next)}
      />
      {lockedReason === undefined && source.isFailed ? (
        <SourceError
          testId={errorTestId}
          onRetry={() => {
            if (canRetry) {
              source.retry();
            }
          }}
        >
          {t('equipment-form:sourceError')}
        </SourceError>
      ) : null}
    </Stack>
  );
}

function FieldGroup({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    // Trình duyệt không cho fieldset hẹp hơn nội dung, nên phải bỏ mức tối thiểu đó.
    <Fieldset legend={legend} style={{ minWidth: 0 }}>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
        {children}
      </SimpleGrid>
    </Fieldset>
  );
}

const idValue = (id: number | null) => (id === null ? null : String(id));
const idOf = (value: string | null) => (value === null ? null : Number(value));

export function EquipmentFormModal({
  target,
  catalogs,
  os,
  conflict,
  isSubmitting,
  submitError,
  onLatestLoaded,
  onClose,
  onSubmit,
}: EquipmentFormModalProps) {
  const { t, i18n } = useTranslation([
    'equipment-form',
    'equipment',
    'customers',
    'common',
    'users',
    'auth',
  ]);
  const { can } = useSession();
  const { ready, userId } = useSessionReady();
  const canViewCustomers = can('customer.view');
  const canManageSla = can('sla.manage');
  const canViewSensitive = can('equipment.view_sensitive');

  const [form, setForm] = useState<FormState>(() =>
    target.kind === 'edit'
      ? { draft: draftFromEquipment(target.base, canViewSensitive), base: target.base }
      : { draft: emptyEquipmentDraft(canViewSensitive), base: null },
  );
  const { draft, base } = form;
  const dateInputs = useRef<Partial<Record<EquipmentDateField, HTMLInputElement | null>>>({});

  // 404 chỉ nói về trạm khi lần gửi đó có đổi trạm. Chụp lúc gửi, vì nháp có thể đã đổi tiếp.
  const [submittedWithChangedStation, setSubmittedWithChangedStation] = useState(false);
  const errors = useFieldErrors(EQUIPMENT_FORM_FIELDS, submitError, {
    codeToField: submittedWithChangedStation
      ? { ...CODE_TO_FIELD, NOT_FOUND: 'station_id' }
      : CODE_TO_FIELD,
    textByCode: TEXT_BY_CODE,
  });

  const canRetry = ready && !isSubmitting;
  const customerId = draft.refs.customer_id;
  // Hook trạm, chi nhánh và danh sách khách không tự kiểm phiên, nên phải truyền `ready` vào.
  const stationsDenied = useDeniedQuery(orgKeys.listStations(userId));
  const stations = toSourceState(
    useListStations(ready && stationsDenied.deniedError === null),
    stationsDenied,
  );
  const branchesDenied = useDeniedQuery(customersKeys.listBranches(userId, customerId));
  const branches = toSourceState(
    useListBranches(
      customerId,
      ready && canViewCustomers && customerId !== null && branchesDenied.deniedError === null,
    ),
    branchesDenied,
  );
  const slaDenied = useDeniedQuery(slaKeys.listSlaLevels(userId));
  const slaLevels = toSourceState(
    useListSlaLevels(canManageSla && slaDenied.deniedError === null),
    slaDenied,
  );

  const updateDraft = (change: (prev: EquipmentDraft) => EquipmentDraft) =>
    setForm((prev) => ({ ...prev, draft: change(prev.draft) }));
  const changeText = (field: EquipmentTextField, value: string) => {
    updateDraft((prev) => ({ ...prev, text: { ...prev.text, [field]: value } }));
    errors.clear(field);
  };
  const changeDate = (field: EquipmentDateField, value: string) => {
    updateDraft((prev) => ({ ...prev, dates: { ...prev.dates, [field]: value } }));
    errors.clear(field);
  };
  const changeCode = (field: EquipmentCatalogField, value: string | null) => {
    updateDraft((prev) => ({ ...prev, codes: { ...prev.codes, [field]: value } }));
    errors.clear(field);
  };
  const changeRef = (field: Exclude<EquipmentRefField, 'customer_id'>, value: number | null) => {
    updateDraft((prev) => ({ ...prev, refs: { ...prev.refs, [field]: value } }));
    errors.clear(field);
  };
  const handleCustomerChange = (value: number | null) => {
    // Quay lại khách từng bị từ chối thì phải đọc lại, không hiện lỗi cũ.
    branchesDenied.retry();
    updateDraft((prev) => changeCustomer(prev, value));
    errors.clear('customer_id', 'branch_id');
  };
  const changeBios = (bios: BiosDraft) => {
    updateDraft((prev) => ({ ...prev, bios }));
    errors.clear('bios_password');
  };
  const changeBiosMode = (mode: string) =>
    changeBios(
      mode === 'set'
        ? { mode, value: '' }
        : mode === 'clear'
          ? { mode, confirmed: false }
          : { mode: 'keep' },
    );

  const loadLatest = (record: EquipmentDetailDto) => {
    setForm({ draft: draftFromEquipment(record, canViewSensitive), base: record });
    errors.setClientErrors({});
    onLatestLoaded();
  };

  const handleSubmit = () => {
    // Ngày nhập dở có giá trị `''`, nên chỉ trình duyệt biết là sai. Gửi đi sẽ thành xóa ngày.
    const badDates = new Set(
      EQUIPMENT_DATE_FIELDS.filter(
        (field) => dateInputs.current[field]?.validity.badInput === true,
      ),
    );
    const found = validateEquipmentDraft(draft, base === null ? 'create' : 'edit', badDates);
    errors.setClientErrors(found);
    if (Object.keys(found).length > 0) {
      return;
    }
    setSubmittedWithChangedStation(base === null || draft.refs.station_id !== base.station_id);
    const { openSeq } = target;
    onSubmit(
      base === null
        ? { kind: 'create', openSeq, input: buildEquipmentCreate(draft) }
        : { kind: 'edit', openSeq, id: base.id, input: buildEquipmentUpdate(draft, base) },
    );
  };

  // Mục đã ngừng chỉ còn chọn được khi bản gốc đang dùng nó.
  const optionsOf = <T extends { active: boolean }>(
    items: readonly T[] | undefined,
    toOption: (item: T) => FilterOption,
    baseValue: string | null,
  ): FilterOption[] =>
    (items ?? []).flatMap((item) => {
      const { value, label } = toOption(item);
      if (!item.active && value !== baseValue) {
        return [];
      }
      return [{ value, label: item.active ? label : t('equipment:filters.inactive', { label }) }];
    });
  const namedOption = ({ id, name }: { id: number; name: string }): FilterOption => ({
    value: String(id),
    label: name,
  });
  const stationOptions = optionsOf(stations.data, namedOption, idValue(base?.station_id ?? null));
  const slaOptions = optionsOf(slaLevels.data, namedOption, idValue(base?.sla_level_id ?? null));
  const branchOptions = (branches.data ?? []).map(namedOption);

  /** Tên có sẵn trong bản gốc chỉ đúng khi ô còn giữ giá trị của bản gốc. */
  const baseName = (
    field: EquipmentRefField,
    ref: 'customer' | 'branch' | 'station' | 'sla_level',
  ): string | null =>
    base !== null && draft.refs[field] === base[field] ? (base[ref]?.name ?? null) : null;
  const currentValue = t('equipment-form:currentValue');

  // Truy vấn bị tắt vẫn báo đang tải và vẫn trả bản trong cache, nên xét quyền trước nguồn.
  const branchLockedReason = !canViewCustomers
    ? missingPermissionText(t, 'customer.view')
    : customerId === null
      ? t('equipment:filters.branchNeedsCustomer')
      : undefined;
  const slaLockedReason = canManageSla ? undefined : missingPermissionText(t, 'sla.manage');

  const renderText = (field: Exclude<EquipmentTextField, 'note'>) => (
    <TextInput
      label={t(`equipment-form:fields.${field}`)}
      withAsterisk={field === 'serial_no'}
      value={draft.text[field]}
      disabled={isSubmitting}
      error={errors.errorOf(field)}
      autoComplete="off"
      classNames={INPUT_CLASS_NAMES}
      styles={INPUT_STYLES}
      onChange={(event) => changeText(field, event.currentTarget.value)}
    />
  );
  const renderCatalog = (field: EquipmentCatalogField, source: SourceState<CatalogItemDto[]>) => (
    <SourceSelect
      label={t(`equipment-form:fields.${field}`)}
      value={draft.codes[field]}
      source={source}
      options={optionsOf(
        source.data,
        (item) => ({ value: item.code, label: catalogLabel([item], item.code, i18n.language) }),
        base?.[field] ?? null,
      )}
      currentLabel={currentValue}
      {...(field === 'equipment_type' ? {} : { emptyLabel: t('equipment-form:none') })}
      searchable={field === 'equipment_type'}
      disabled={isSubmitting}
      error={errors.errorOf(field)}
      errorTestId={`source-error-${field}`}
      canRetry={canRetry}
      onChange={(value) => changeCode(field, value)}
    />
  );

  const { bios } = draft;
  const biosModes = [
    { value: 'keep', label: t(`equipment-form:bios.${base === null ? 'unset' : 'keep'}`) },
    { value: 'set', label: t('equipment-form:bios.set') },
    ...(base?.has_bios_password === true
      ? [{ value: 'clear', label: t('equipment-form:bios.clear') }]
      : []),
  ];

  return (
    <FormModalShell
      opened
      title={t(`equipment-form:${base === null ? 'createTitle' : 'editTitle'}`)}
      isSubmitting={isSubmitting}
      submitLabel={t(`customers:sync.${isSubmitting ? 'saving' : 'save'}`)}
      cancelLabel={conflict?.status === 'missing' ? t('common:close') : t('customers:sync.cancel')}
      submitDisabled={conflict !== null}
      generalError={errors.general}
      size="xl"
      onClose={onClose}
      onSubmit={handleSubmit}
    >
      {conflict !== null ? (
        // Ở điện thoại thân hộp là cột flex, để trần thì khối cảnh báo bị ép còn một dòng.
        <Box style={{ flexShrink: 0 }}>
          <ConflictAlert latest={conflict} onLoad={loadLatest} />
        </Box>
      ) : null}

      <FieldGroup legend={t('equipment-form:groups.identity')}>
        {renderText('serial_no')}
        {renderText('terminal_no')}
        {renderCatalog('equipment_type', catalogs.EQUIPMENT_TYPE)}
        {renderText('model')}
        {renderText('manufacturer')}
        {renderText('distributor')}
      </FieldGroup>

      <FieldGroup legend={t('equipment-form:groups.place')}>
        <Stack gap="xs" style={{ minWidth: 0 }}>
          <CustomerPicker
            label={t('equipment-form:fields.customer_id')}
            value={customerId}
            fallbackLabel={baseName('customer_id', 'customer')}
            required
            disabled={isSubmitting}
            sourcesEnabled={ready}
            error={errors.errorOf('customer_id')}
            onChange={handleCustomerChange}
          />
          {base !== null && base.contacts.length > 0 ? (
            <Text size="sm" c={tokens.colors.muted}>
              {t('equipment-form:customerHasContacts')}
            </Text>
          ) : null}
        </Stack>
        <SourceSelect
          label={t('equipment-form:fields.branch_id')}
          value={idValue(draft.refs.branch_id)}
          source={branches}
          options={branchOptions}
          currentLabel={baseName('branch_id', 'branch') ?? currentValue}
          emptyLabel={t('equipment-form:none')}
          lockedReason={branchLockedReason}
          searchable={branchOptions.length > SEARCHABLE_OVER}
          disabled={isSubmitting}
          error={errors.errorOf('branch_id')}
          errorTestId="source-error-branch_id"
          canRetry={canRetry}
          onChange={(value) => changeRef('branch_id', idOf(value))}
        />
        <SourceSelect
          label={t('equipment-form:fields.station_id')}
          value={idValue(draft.refs.station_id)}
          source={stations}
          options={stationOptions}
          currentLabel={baseName('station_id', 'station') ?? currentValue}
          searchable
          disabled={isSubmitting}
          error={errors.errorOf('station_id')}
          errorTestId="source-error-station_id"
          canRetry={canRetry}
          onChange={(value) => changeRef('station_id', idOf(value))}
        />
      </FieldGroup>

      <FieldGroup legend={t('equipment-form:groups.status')}>
        {renderCatalog('equipment_status', catalogs.EQUIPMENT_STATUS)}
        {renderCatalog('service_status', catalogs.SERVICE_STATUS)}
        <SourceSelect
          label={t('equipment-form:fields.sla_level_id')}
          value={idValue(draft.refs.sla_level_id)}
          source={slaLevels}
          options={slaOptions}
          currentLabel={baseName('sla_level_id', 'sla_level') ?? currentValue}
          emptyLabel={t('equipment-form:noSla')}
          lockedReason={slaLockedReason}
          disabled={isSubmitting}
          error={errors.errorOf('sla_level_id')}
          errorTestId="source-error-sla_level_id"
          canRetry={canRetry}
          onChange={(value) => changeRef('sla_level_id', idOf(value))}
        />
        {renderText('contract_no')}
      </FieldGroup>

      <FieldGroup legend={t('equipment-form:groups.dates')}>
        {EQUIPMENT_DATE_FIELDS.map((field) => (
          <TextInput
            key={field}
            ref={(node) => {
              dateInputs.current[field] = node;
            }}
            type="date"
            label={t(`equipment-form:fields.${field}`)}
            value={draft.dates[field]}
            disabled={isSubmitting}
            error={errors.errorOf(field)}
            classNames={INPUT_CLASS_NAMES}
            styles={INPUT_STYLES}
            onChange={(event) => changeDate(field, event.currentTarget.value)}
          />
        ))}
      </FieldGroup>

      <FieldGroup legend={t('equipment-form:groups.software')}>
        {renderText('software_version')}
        {renderText('firmware_version')}
        {renderCatalog('os', os)}
        {renderText('os_version')}
      </FieldGroup>

      {bios !== null ? (
        <Fieldset legend={t('equipment-form:groups.bios')} style={{ minWidth: 0 }}>
          <Stack gap="md">
            <SegmentedControl
              aria-label={t('equipment-form:groups.bios')}
              data={biosModes}
              value={bios.mode}
              disabled={isSubmitting}
              styles={SEGMENT_STYLES}
              onChange={changeBiosMode}
            />
            {bios.mode === 'set' ? (
              <PasswordInput
                label={t('equipment-form:bios.newValue')}
                description={t('equipment-form:bios.spaceHint')}
                value={bios.value}
                disabled={isSubmitting}
                error={errors.errorOf('bios_password')}
                autoComplete="new-password"
                visibilityToggleFocusable
                visibilityToggleButtonProps={{
                  'aria-label': t('auth:togglePasswordVisibility'),
                  className: 'vpm-touch-control',
                }}
                classNames={PASSWORD_CLASS_NAMES}
                styles={PASSWORD_STYLES}
                onChange={(event) => changeBios({ mode: 'set', value: event.currentTarget.value })}
              />
            ) : null}
            {bios.mode === 'clear' ? (
              <Checkbox
                label={t('equipment-form:bios.confirmClear')}
                checked={bios.confirmed}
                disabled={isSubmitting}
                error={errors.errorOf('bios_password')}
                styles={CHECKBOX_STYLES}
                onChange={(event) =>
                  changeBios({ mode: 'clear', confirmed: event.currentTarget.checked })
                }
              />
            ) : null}
          </Stack>
        </Fieldset>
      ) : null}

      <Fieldset legend={t('equipment-form:groups.note')} style={{ minWidth: 0 }}>
        <Textarea
          label={t('equipment-form:fields.note')}
          value={draft.text.note}
          disabled={isSubmitting}
          error={errors.errorOf('note')}
          autosize
          minRows={3}
          classNames={INPUT_CLASS_NAMES}
          styles={INPUT_STYLES}
          onChange={(event) => changeText('note', event.currentTarget.value)}
        />
      </Fieldset>
    </FormModalShell>
  );
}
