import {
  SYSTEM_SETTINGS,
  type SettingKey,
  type SystemSettingsPatch,
  type SystemSettingsResponse,
} from '@vpm/shared';

export type NumericSettingKey = Exclude<SettingKey, 'timezone'>;

export const SETTING_NUMERIC_KEYS = Object.keys(SYSTEM_SETTINGS).filter(
  (key): key is NumericSettingKey => key !== 'timezone',
);

export type SettingsUnitKey = 'seconds' | 'hours' | 'months' | 'times' | 'minutes' | 'emails';

export const SETTING_UNIT_KEYS: Record<NumericSettingKey, SettingsUnitKey> = {
  bam_don_threshold_seconds: 'seconds',
  offline_max_delay_hours: 'hours',
  eml_retention_months: 'months',
  'auth.max_failed_logins': 'times',
  'auth.lockout_minutes': 'minutes',
  'auth.session_idle_minutes': 'minutes',
  'auth.session_absolute_hours': 'hours',
  'email.queue_wait_minutes': 'minutes',
  'email.queue_max_waiting': 'emails',
};

export type SettingsDraft = Record<NumericSettingKey, string>;

export type SettingFieldError =
  { code: 'required' } | { code: 'integer' } | { code: 'range'; min: number; max: number };

export type SettingsDraftErrors = Partial<Record<NumericSettingKey, SettingFieldError>>;

export type BuildSettingsPatchResult =
  { ok: true; patch: SystemSettingsPatch } | { ok: false; errors: SettingsDraftErrors };

const INTEGER_ONLY_RE = /^\d+$/;

export function getSettingBounds(key: NumericSettingKey): { min: number; max: number } {
  const schema = SYSTEM_SETTINGS[key].schema;
  const min = schema.minValue;
  const max = schema.maxValue;
  if (min === null || max === null) {
    throw new Error('Missing numeric bounds in SYSTEM_SETTINGS schema');
  }
  return { min, max };
}

export function createSettingsDraft(loaded: SystemSettingsResponse): SettingsDraft {
  const draft = {} as SettingsDraft;
  for (const key of SETTING_NUMERIC_KEYS) {
    draft[key] = String(loaded[key].value);
  }
  return draft;
}

export function validateSettingField(
  key: NumericSettingKey,
  raw: string,
): { ok: true; value: number } | { ok: false; error: SettingFieldError } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: { code: 'required' } };
  }
  if (!INTEGER_ONLY_RE.test(trimmed)) {
    return { ok: false, error: { code: 'integer' } };
  }
  const num = Number(trimmed);
  const parsed = SYSTEM_SETTINGS[key].schema.safeParse(num);
  if (!parsed.success) {
    const { min, max } = getSettingBounds(key);
    return { ok: false, error: { code: 'range', min, max } };
  }
  return { ok: true, value: parsed.data };
}

export function isSettingsDraftDirty(
  loaded: SystemSettingsResponse,
  draft: SettingsDraft,
): boolean {
  const result = buildSettingsPatch(loaded, draft);
  if (!result.ok) {
    return true;
  }
  return Object.keys(result.patch).length > 0;
}

export function buildSettingsPatch(
  loaded: SystemSettingsResponse,
  draft: SettingsDraft,
): BuildSettingsPatchResult {
  const errors: SettingsDraftErrors = {};
  const patch: SystemSettingsPatch = {};
  let hasError = false;

  for (const key of SETTING_NUMERIC_KEYS) {
    const result = validateSettingField(key, draft[key]);
    if (!result.ok) {
      errors[key] = result.error;
      hasError = true;
      continue;
    }
    if (result.value !== loaded[key].value) {
      patch[key] = result.value;
    }
  }

  if (hasError) {
    return { ok: false, errors };
  }
  return { ok: true, patch };
}
