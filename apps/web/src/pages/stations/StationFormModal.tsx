import {
  Alert,
  Button,
  Checkbox,
  Group,
  Modal,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { IconAlertCircle } from '@tabler/icons-react';
import { ApiRequestError } from '@vpm/api-client';
import {
  STATION_TYPES,
  type CreateStationInput,
  type StationDto,
  type StationType,
  type UpdateStationInput,
} from '@vpm/shared';
import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { extractFieldErrors, translateApiError } from '../../i18n/api-error';
import { tokens } from '../../theme/tokens.gen';
import { ConflictAlert } from '../customers/WriteFeedback';
import type { LatestRecord } from '../users/useLatestRecord';
import { isUsableStation, resolveStationParentOptions, ROOT_PARENT_VALUE } from './station-tree';

export type StationModalTarget =
  | { kind: 'create-root'; openSeq: number }
  | { kind: 'create-child'; parent: StationDto; openSeq: number }
  | { kind: 'edit'; station: StationDto; openSeq: number };

export type StationFormSubmitPayload =
  | { kind: 'create'; openSeq: number; input: CreateStationInput }
  | { kind: 'edit'; openSeq: number; id: number; input: UpdateStationInput };

export interface StationFormModalProps {
  opened: boolean;
  target: StationModalTarget | null;
  stations: readonly StationDto[];
  canSelectRoot: boolean;
  isSubmitting: boolean;
  writeLocked?: boolean;
  submitError: unknown;
  conflict: (LatestRecord<StationDto> & { reload: () => void }) | null;
  onLatestLoaded: (record: StationDto) => void;
  onClose: () => void;
  onSubmit: (payload: StationFormSubmitPayload) => Promise<void> | void;
}

function getTargetKey(target: StationModalTarget | null): string {
  if (!target) {
    return 'closed';
  }
  if (target.kind === 'create-root') {
    return `create-root:${target.openSeq}`;
  }
  if (target.kind === 'create-child') {
    return `create-child:${target.parent.id}:${target.openSeq}`;
  }
  return `edit:${target.station.id}:${target.openSeq}`;
}

function initialParentId(target: StationModalTarget): number | null {
  if (target.kind === 'create-root') {
    return null;
  }
  if (target.kind === 'create-child') {
    return target.parent.id;
  }
  return target.station.parent_id;
}

interface StationFormBodyProps {
  target: StationModalTarget;
  stations: readonly StationDto[];
  canSelectRoot: boolean;
  isSubmitting: boolean;
  writeLocked: boolean;
  submitError: unknown;
  conflict: (LatestRecord<StationDto> & { reload: () => void }) | null;
  onLatestLoaded: (record: StationDto) => void;
  onClose: () => void;
  onSubmit: (payload: StationFormSubmitPayload) => Promise<void> | void;
}

function StationFormBody({
  target,
  stations,
  canSelectRoot,
  isSubmitting,
  writeLocked,
  submitError,
  conflict,
  onLatestLoaded,
  onClose,
  onSubmit,
}: StationFormBodyProps) {
  const { t } = useTranslation(['teams', 'common', 'errors']);

  const [base, setBase] = useState<StationDto | null>(() =>
    target.kind === 'edit' ? target.station : null,
  );
  const [parentId, setParentId] = useState<number | null>(() => initialParentId(target));
  const [name, setName] = useState<string>(() =>
    target.kind === 'edit' ? target.station.name : '',
  );
  const [stationType, setStationType] = useState<StationType>(() =>
    target.kind === 'edit' ? target.station.type : 'OPT',
  );
  const [province, setProvince] = useState<string>(() =>
    target.kind === 'edit' ? (target.station.province ?? '') : '',
  );
  const [city, setCity] = useState<string>(() =>
    target.kind === 'edit' ? (target.station.city ?? '') : '',
  );
  const [active, setActive] = useState<boolean>(() =>
    target.kind === 'edit' ? target.station.active : true,
  );
  const [nameRequiredError, setNameRequiredError] = useState<boolean>(false);

  const editingStation = base;
  const mode = target.kind === 'edit' ? 'edit' : 'create';
  const submitDisabled = isSubmitting || writeLocked || conflict !== null;

  const loadLatest = (record: StationDto) => {
    if (!isUsableStation(record)) {
      return;
    }
    setBase(record);
    setParentId(record.parent_id);
    setName(record.name);
    setStationType(record.type);
    setProvince(record.province ?? '');
    setCity(record.city ?? '');
    setActive(record.active);
    setNameRequiredError(false);
    onLatestLoaded(record);
  };

  const { options: parentOptions, hasExternalParent } = useMemo(
    () =>
      resolveStationParentOptions({
        stations,
        allStations: canSelectRoot,
        mode,
        editingStation,
        rootLabel: t('teams:stations.form.parentRoot'),
        outsideScopeLabel: (id) => t('teams:stations.form.parentOutsideScope', { id }),
      }),
    [stations, canSelectRoot, mode, editingStation, t],
  );

  const typeOptions = useMemo(
    () =>
      STATION_TYPES.map((code) => ({
        value: code,
        label: t(`teams:stations.types.${code}`),
      })),
    [t],
  );

  const serverFieldErrors = useMemo(
    () => (submitError ? extractFieldErrors(t, submitError) : {}),
    [submitError, t],
  );
  const translatedError = submitError ? translateApiError(t, submitError) : null;
  const cycleParentError =
    submitError instanceof ApiRequestError && submitError.code === 'STATION_CYCLE'
      ? translatedError
      : undefined;

  const parentSelectValue = parentId === null ? ROOT_PARENT_VALUE : String(parentId);
  const keepingExternalParent =
    hasExternalParent && editingStation !== null && parentId === editingStation.parent_id;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (submitDisabled) {
      return;
    }

    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setNameRequiredError(true);
      return;
    }
    setNameRequiredError(false);

    const normalizedProvince = province.trim();
    const normalizedCity = city.trim();
    const sharedFields = {
      parent_id: parentId,
      name: trimmedName,
      type: stationType,
      province: normalizedProvince.length > 0 ? normalizedProvince : null,
      city: normalizedCity.length > 0 ? normalizedCity : null,
      active,
    };

    if (target.kind === 'edit') {
      if (base === null || !isUsableStation(base)) {
        return;
      }
      void onSubmit({
        kind: 'edit',
        openSeq: target.openSeq,
        id: base.id,
        input: { ...sharedFields, base_version: base.version },
      });
    } else {
      void onSubmit({
        kind: 'create',
        openSeq: target.openSeq,
        input: sharedFields,
      });
    }
  };

  const alertToken = tokens.components['alert-danger'];

  return (
    <form onSubmit={handleSubmit} noValidate>
      <Stack gap="md">
        <Select
          label={t('teams:stations.form.parent')}
          description={
            keepingExternalParent ? t('teams:stations.form.parentOutsideScopeHint') : undefined
          }
          data={parentOptions}
          value={parentSelectValue}
          allowDeselect={false}
          searchable={parentOptions.length > 8}
          disabled={isSubmitting}
          error={serverFieldErrors['parent_id'] ?? cycleParentError}
          classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
          styles={{
            input: {
              fontSize: tokens.typography['body-lg'].fontSize,
            },
          }}
          onChange={(val) => {
            if (val === null) {
              return;
            }
            if (val === ROOT_PARENT_VALUE) {
              setParentId(null);
            } else {
              const parsed = Number(val);
              if (Number.isSafeInteger(parsed) && parsed >= 1) {
                setParentId(parsed);
              }
            }
          }}
        />

        <TextInput
          required
          label={t('teams:stations.form.name')}
          placeholder={t('teams:stations.form.namePlaceholder')}
          value={name}
          maxLength={200}
          disabled={isSubmitting}
          error={
            nameRequiredError ? t('teams:stations.form.nameRequired') : serverFieldErrors['name']
          }
          classNames={{ input: 'vpm-touch-input' }}
          styles={{
            input: {
              fontSize: tokens.typography['body-lg'].fontSize,
            },
          }}
          onChange={(e) => {
            setName(e.currentTarget.value);
            if (nameRequiredError) {
              setNameRequiredError(false);
            }
          }}
        />

        <Select
          required
          label={t('teams:stations.form.type')}
          data={typeOptions}
          value={stationType}
          allowDeselect={false}
          disabled={isSubmitting}
          error={serverFieldErrors['type']}
          classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
          styles={{
            input: {
              fontSize: tokens.typography['body-lg'].fontSize,
            },
          }}
          onChange={(val) => {
            if (val === 'OPT' || val === 'BRANCH') {
              setStationType(val);
            }
          }}
        />

        <TextInput
          label={t('teams:stations.form.province')}
          placeholder={t('teams:stations.form.provincePlaceholder')}
          value={province}
          maxLength={200}
          disabled={isSubmitting}
          error={serverFieldErrors['province']}
          classNames={{ input: 'vpm-touch-input' }}
          styles={{
            input: {
              fontSize: tokens.typography['body-lg'].fontSize,
            },
          }}
          onChange={(e) => setProvince(e.currentTarget.value)}
        />

        <TextInput
          label={t('teams:stations.form.city')}
          placeholder={t('teams:stations.form.cityPlaceholder')}
          value={city}
          maxLength={200}
          disabled={isSubmitting}
          error={serverFieldErrors['city']}
          classNames={{ input: 'vpm-touch-input' }}
          styles={{
            input: {
              fontSize: tokens.typography['body-lg'].fontSize,
            },
          }}
          onChange={(e) => setCity(e.currentTarget.value)}
        />

        <Checkbox
          label={t('teams:stations.form.active')}
          checked={active}
          disabled={isSubmitting}
          onChange={(e) => setActive(e.currentTarget.checked)}
          styles={{
            root: {
              minHeight: tokens.spacing['touch-target'],
              display: 'flex',
              alignItems: 'center',
            },
            body: {
              width: '100%',
              alignItems: 'center',
            },
            labelWrapper: {
              flex: 1,
            },
            label: {
              display: 'flex',
              alignItems: 'center',
              minHeight: tokens.spacing['touch-target'],
              width: '100%',
              cursor: isSubmitting ? 'not-allowed' : 'pointer',
            },
          }}
        />

        {conflict !== null ? (
          <ConflictAlert latest={conflict} onLoad={loadLatest} />
        ) : translatedError ? (
          <Alert
            role="alert"
            radius="md"
            icon={<IconAlertCircle size={18} stroke={2} aria-hidden="true" />}
            styles={{
              root: {
                backgroundColor: alertToken.backgroundColor,
                color: alertToken.textColor,
                borderRadius: alertToken.rounded,
                padding: alertToken.padding,
              },
              message: {
                color: alertToken.textColor,
              },
              icon: {
                color: alertToken.textColor,
              },
            }}
          >
            <Text size="sm" style={{ color: alertToken.textColor }}>
              {translatedError}
            </Text>
          </Alert>
        ) : null}

        <Group justify="flex-end" wrap="wrap" gap="sm">
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            disabled={isSubmitting}
            onClick={onClose}
          >
            {conflict?.status === 'missing'
              ? t('common:close')
              : t('teams:stations.actions.cancel')}
          </Button>
          <Button
            type="submit"
            className="vpm-touch-control"
            loading={isSubmitting}
            disabled={submitDisabled}
          >
            {isSubmitting ? t('teams:stations.actions.saving') : t('teams:stations.actions.save')}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

export function StationFormModal({
  opened,
  target,
  stations,
  canSelectRoot,
  isSubmitting,
  writeLocked = false,
  submitError,
  conflict,
  onLatestLoaded,
  onClose,
  onSubmit,
}: StationFormModalProps) {
  const { t } = useTranslation(['teams', 'common']);

  const title =
    target?.kind === 'edit'
      ? t('teams:stations.form.editTitle')
      : target?.kind === 'create-child'
        ? t('teams:stations.form.createChildTitle')
        : t('teams:stations.form.createRootTitle');

  const handleClose = () => {
    if (isSubmitting) {
      return;
    }
    onClose();
  };

  return (
    <Modal
      opened={opened && target !== null}
      onClose={handleClose}
      title={title}
      centered
      radius="lg"
      closeButtonProps={{
        'aria-label': t('common:close'),
        className: 'vpm-touch-control',
      }}
    >
      {opened && target !== null ? (
        <StationFormBody
          key={getTargetKey(target)}
          target={target}
          stations={stations}
          canSelectRoot={canSelectRoot}
          isSubmitting={isSubmitting}
          writeLocked={writeLocked}
          submitError={submitError}
          conflict={conflict}
          onLatestLoaded={onLatestLoaded}
          onClose={handleClose}
          onSubmit={onSubmit}
        />
      ) : null}
    </Modal>
  );
}
