import {
  Alert,
  Button,
  Card,
  Group,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconCheck } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import type { SystemSettingsResponse } from '@vpm/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import { settingsKeys, useGetSettings, useUpdateSettings } from '../../queries/settings';
import { useSession } from '../../session/useSession';
import {
  buildSettingsPatch,
  createSettingsDraft,
  isSettingsDraftDirty,
  SETTING_NUMERIC_KEYS,
  SETTING_UNIT_KEYS,
  type NumericSettingKey,
  type SettingFieldError,
  type SettingsDraft,
  type SettingsDraftErrors,
} from './settings-form';

const SYSTEM_NUMERIC_KEYS: readonly NumericSettingKey[] = SETTING_NUMERIC_KEYS.filter(
  (key) => !key.startsWith('auth.'),
);
const AUTH_NUMERIC_KEYS: readonly NumericSettingKey[] = SETTING_NUMERIC_KEYS.filter((key) =>
  key.startsWith('auth.'),
);

export function SettingsPage() {
  const { t } = useTranslation(['settings', 'errors', 'common']);
  const queryClient = useQueryClient();
  const { me, getScopeGeneration } = useSession();
  const userId = me?.id ?? null;
  const settingsQuery = useGetSettings();
  const updateMutation = useUpdateSettings();

  const [loaded, setLoaded] = useState<SystemSettingsResponse | null>(null);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [fieldErrors, setFieldErrors] = useState<SettingsDraftErrors>({});
  const [saveError, setSaveError] = useState<unknown>(null);
  const [saveSucceeded, setSaveSucceeded] = useState(false);

  const initializedRef = useRef(false);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (
      !initializedRef.current &&
      settingsQuery.isFetchedAfterMount &&
      !settingsQuery.isError &&
      settingsQuery.data
    ) {
      initializedRef.current = true;
      setLoaded(settingsQuery.data);
      setDraft(createSettingsDraft(settingsQuery.data));
    }
  }, [settingsQuery.data, settingsQuery.isError, settingsQuery.isFetchedAfterMount]);

  function translateFieldError(error: SettingFieldError | undefined): string | undefined {
    if (!error) {
      return undefined;
    }
    if (error.code === 'range') {
      return t('settings:validation.range', { min: error.min, max: error.max });
    }
    return t(`settings:validation.${error.code}`);
  }

  function handleFieldChange(key: NumericSettingKey, value: string): void {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
    setSaveSucceeded(false);
    setSaveError(null);
    setFieldErrors((prev) => {
      if (!prev[key]) {
        return prev;
      }
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const expectedScope = getScopeGeneration();
    if (!loaded || !draft || submittingRef.current || updateMutation.isPending) {
      return;
    }

    const liveState = queryClient.getQueryState<SystemSettingsResponse, Error>(
      settingsKeys.getSettings(userId),
    );
    if (!liveState || liveState.status !== 'success' || liveState.data === undefined) {
      return;
    }

    const patchResult = buildSettingsPatch(loaded, draft);
    if (!patchResult.ok) {
      setFieldErrors(patchResult.errors);
      setSaveSucceeded(false);
      setSaveError(null);
      return;
    }

    if (Object.keys(patchResult.patch).length === 0) {
      return;
    }

    submittingRef.current = true;
    setFieldErrors({});
    setSaveError(null);
    setSaveSucceeded(false);

    updateMutation.mutate(
      { patch: patchResult.patch, expectedScope },
      {
        onSuccess: (writeResult) => {
          if (!mountedRef.current || writeResult.status !== 'succeeded') {
            return;
          }
          setLoaded(writeResult.data);
          setDraft(createSettingsDraft(writeResult.data));
          setFieldErrors({});
          setSaveSucceeded(true);
        },
        onError: (error) => {
          if (!mountedRef.current) {
            return;
          }
          setSaveError(error);
        },
        onSettled: () => {
          submittingRef.current = false;
        },
      },
    );
  }

  if (!loaded && settingsQuery.isError) {
    return (
      <Stack gap="md">
        <Title order={2}>{t('settings:title')}</Title>
        <ErrorState error={settingsQuery.error} onRetry={() => void settingsQuery.refetch()} />
      </Stack>
    );
  }

  if (!loaded || !draft) {
    return (
      <Stack gap="md">
        <Title order={2}>{t('settings:title')}</Title>
        <LoadingState rows={6} />
      </Stack>
    );
  }

  const isDirty = isSettingsDraftDirty(loaded, draft);
  const isSaving = updateMutation.isPending;

  function renderNumericField(key: NumericSettingKey) {
    const unit = t(`settings:units.${SETTING_UNIT_KEYS[key]}`);
    const defaultLine = t('settings:defaultValue', {
      value: loaded![key].default,
      unit,
    });
    const errorMessage = translateFieldError(fieldErrors[key]);

    return (
      <div key={key} data-setting-key={key}>
        <TextInput
          label={t(`settings:fields.${key}.label`)}
          description={defaultLine}
          value={draft![key]}
          onChange={(event) => handleFieldChange(key, event.currentTarget.value)}
          inputMode="numeric"
          rightSection={
            <Text
              size="xs"
              c="dimmed"
              pr="xs"
              data-setting-unit={SETTING_UNIT_KEYS[key]}
              style={{ whiteSpace: 'nowrap' }}
            >
              {unit}
            </Text>
          }
          rightSectionWidth={72}
          error={errorMessage}
          disabled={isSaving}
          styles={{
            input: { fontSize: '16px', minHeight: '48px' },
          }}
        />
        {key === 'eml_retention_months' && (
          <Text size="xs" c="dimmed" mt={4} data-testid="eml-retention-note">
            {t('settings:emlRetentionNote')}
          </Text>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      <Stack gap="md" pb="xl">
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <Title order={2}>{t('settings:title')}</Title>
          <Button
            type="submit"
            className="vpm-touch-control"
            loading={isSaving}
            disabled={!isDirty || isSaving}
          >
            {isSaving ? t('settings:saving') : t('settings:save')}
          </Button>
        </Group>

        {saveSucceeded && (
          <Alert
            role="status"
            color="green"
            radius="md"
            icon={<IconCheck size={18} stroke={2} aria-hidden="true" />}
          >
            {t('settings:saved')}
          </Alert>
        )}

        {saveSucceeded && settingsQuery.isError && (
          <Alert role="alert" color="yellow" radius="md" data-testid="settings-reload-error">
            <Group justify="space-between" align="center" wrap="wrap" gap="sm">
              <Text size="sm">{t('settings:reloadFailed')}</Text>
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                onClick={() => void settingsQuery.refetch()}
              >
                {t('common:retry')}
              </Button>
            </Group>
          </Alert>
        )}

        {saveError !== null && (
          <Alert role="alert" color="red" radius="md">
            {translateApiError(t, saveError)}
          </Alert>
        )}

        <Card withBorder radius="md" padding="md">
          <Stack gap="md">
            <Title order={3} size="h5">
              {t('settings:groups.system')}
            </Title>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
              <div data-setting-key="timezone">
                <TextInput
                  label={t('settings:fields.timezone.label')}
                  description={t('settings:timezoneDefault', { value: loaded.timezone.default })}
                  value={loaded.timezone.value}
                  readOnly
                  styles={{
                    input: { fontSize: '16px', minHeight: '48px' },
                  }}
                />
                <Text size="xs" c="dimmed" mt={4} data-testid="timezone-readonly-note">
                  {t('settings:timezoneReadOnly')}
                </Text>
              </div>
              {SYSTEM_NUMERIC_KEYS.map(renderNumericField)}
            </SimpleGrid>
          </Stack>
        </Card>

        <Card withBorder radius="md" padding="md">
          <Stack gap="md">
            <Title order={3} size="h5">
              {t('settings:groups.auth')}
            </Title>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
              {AUTH_NUMERIC_KEYS.map(renderNumericField)}
            </SimpleGrid>
          </Stack>
        </Card>
      </Stack>
    </form>
  );
}
