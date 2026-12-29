import { SYSTEM_SETTINGS, type SystemSettingsResponse } from '@vpm/shared';
import { describe, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import {
  buildSettingsPatch,
  createSettingsDraft,
  isSettingsDraftDirty,
  SETTING_NUMERIC_KEYS,
  SETTING_UNIT_KEYS,
  validateSettingField,
  type NumericSettingKey,
} from './settings-form';

const LOADED_DIFFERENT_FROM_DEFAULT: SystemSettingsResponse = {
  timezone: { value: '+07:00', default: '+07:00' },
  bam_don_threshold_seconds: { value: 90, default: 60 },
  offline_max_delay_hours: { value: 12, default: 24 },
  eml_retention_months: { value: 36, default: 24 },
  'auth.max_failed_logins': { value: 7, default: 5 },
  'auth.lockout_minutes': { value: 20, default: 15 },
  'auth.session_idle_minutes': { value: 45, default: 30 },
  'auth.session_absolute_hours': { value: 24, default: 12 },
  'email.queue_wait_minutes': { value: 20, default: 15 },
  'email.queue_max_waiting': { value: 5, default: 10 },
};

const EXPECTED_UNIT_KEYS: Record<NumericSettingKey, string> = {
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

const EXPECTED_BOUNDS: Record<
  NumericSettingKey,
  { min: number; max: number; defaultValue: number }
> = {
  bam_don_threshold_seconds: { min: 1, max: 3600, defaultValue: 60 },
  offline_max_delay_hours: { min: 1, max: 168, defaultValue: 24 },
  eml_retention_months: { min: 1, max: 120, defaultValue: 24 },
  'auth.max_failed_logins': { min: 3, max: 20, defaultValue: 5 },
  'auth.lockout_minutes': { min: 1, max: 1440, defaultValue: 15 },
  'auth.session_idle_minutes': { min: 5, max: 1440, defaultValue: 30 },
  'auth.session_absolute_hours': { min: 1, max: 720, defaultValue: 12 },
  'email.queue_wait_minutes': { min: 1, max: 1440, defaultValue: 15 },
  'email.queue_max_waiting': { min: 1, max: 1000, defaultValue: 10 },
};

describe('settings-form (AD-04)', () => {
  it('SETTING_NUMERIC_KEYS contains the 9 numeric keys in SYSTEM_SETTINGS order excluding timezone', () => {
    const expected = Object.keys(SYSTEM_SETTINGS).filter((k) => k !== 'timezone');
    expectExactIdSet(SETTING_NUMERIC_KEYS, expected, 'numeric setting keys set', { ordered: true });
    expectSafeEqual(SETTING_UNIT_KEYS, EXPECTED_UNIT_KEYS, 'unit keys must match each setting key');
    for (const key of SETTING_NUMERIC_KEYS) {
      expectSafe(
        SYSTEM_SETTINGS[key].default === EXPECTED_BOUNDS[key].defaultValue,
        'SYSTEM_SETTINGS default must match independent spec table',
      );
    }
  });

  it('09-10: createSettingsDraft populates string values from loaded value, never default', () => {
    const draft = createSettingsDraft(LOADED_DIFFERENT_FROM_DEFAULT);
    for (const key of SETTING_NUMERIC_KEYS) {
      expectSafe(
        draft[key] === String(LOADED_DIFFERENT_FROM_DEFAULT[key].value),
        'draft entry must come from loaded value',
      );
      expectSafe(
        draft[key] !== String(LOADED_DIFFERENT_FROM_DEFAULT[key].default),
        'draft must not fall back to default when value differs',
      );
    }
    expectSafe(
      !isSettingsDraftDirty(LOADED_DIFFERENT_FROM_DEFAULT, draft),
      'fresh draft must not be dirty',
    );
  });

  it('09-11: buildSettingsPatch emits exactly one flat key for bam_don_threshold_seconds and trims whitespace', () => {
    const draft = createSettingsDraft(LOADED_DIFFERENT_FROM_DEFAULT);
    draft.bam_don_threshold_seconds = ' 120 ';

    expectSafe(
      isSettingsDraftDirty(LOADED_DIFFERENT_FROM_DEFAULT, draft),
      'modified draft must be dirty',
    );
    const result = buildSettingsPatch(LOADED_DIFFERENT_FROM_DEFAULT, draft);
    expectSafe(result.ok, 'trimmed integer patch must be valid');
    if (result.ok) {
      expectExactIdSet(Object.keys(result.patch), ['bam_don_threshold_seconds'], 'patch keys');
      expectSafeEqual(
        result.patch,
        { bam_don_threshold_seconds: 120 },
        'patch must contain only bam_don_threshold_seconds with trimmed numeric value',
      );
    }
  });

  it('09-11: buildSettingsPatch emits flat dotted key auth.lockout_minutes without nesting auth', () => {
    const draft = createSettingsDraft(LOADED_DIFFERENT_FROM_DEFAULT);
    draft['auth.lockout_minutes'] = '25';

    const result = buildSettingsPatch(LOADED_DIFFERENT_FROM_DEFAULT, draft);
    expectSafe(result.ok, 'auth.lockout_minutes patch must be valid');
    if (result.ok) {
      expectExactIdSet(
        Object.keys(result.patch),
        ['auth.lockout_minutes'],
        'flat dotted patch key',
      );
      expectSafe(
        !Object.prototype.hasOwnProperty.call(result.patch, 'auth'),
        'patch must not nest auth object',
      );
      expectSafe(
        !Object.prototype.hasOwnProperty.call(result.patch, 'timezone'),
        'patch must not include timezone',
      );
      expectSafeEqual(
        result.patch,
        { 'auth.lockout_minutes': 25 },
        'patch must contain exact flat auth.lockout_minutes value',
      );
    }
  });

  it('09-11: reverting edited field back to loaded value yields empty patch and clean draft', () => {
    const draft = createSettingsDraft(LOADED_DIFFERENT_FROM_DEFAULT);
    draft['auth.lockout_minutes'] = '25';
    draft['auth.lockout_minutes'] = '20';

    expectSafe(
      !isSettingsDraftDirty(LOADED_DIFFERENT_FROM_DEFAULT, draft),
      'reverted draft must not be dirty',
    );
    const result = buildSettingsPatch(LOADED_DIFFERENT_FROM_DEFAULT, draft);
    expectSafe(result.ok, 'reverted draft must be valid');
    if (result.ok) {
      expectExactIdSet(Object.keys(result.patch), [], 'reverted patch must be empty');
    }
  });

  it('D2: numerically equal leading-zero inputs (090, " 090 ") are clean while invalid input keeps draft actionable', () => {
    const draftLeadingZero = createSettingsDraft(LOADED_DIFFERENT_FROM_DEFAULT);
    draftLeadingZero.bam_don_threshold_seconds = '090';
    expectSafe(
      !isSettingsDraftDirty(LOADED_DIFFERENT_FROM_DEFAULT, draftLeadingZero),
      '090 when loaded value is 90 must not be dirty',
    );

    const draftPaddedZero = createSettingsDraft(LOADED_DIFFERENT_FROM_DEFAULT);
    draftPaddedZero.bam_don_threshold_seconds = ' 090 ';
    expectSafe(
      !isSettingsDraftDirty(LOADED_DIFFERENT_FROM_DEFAULT, draftPaddedZero),
      'padded 090 when loaded value is 90 must not be dirty',
    );

    const draftInvalid = createSettingsDraft(LOADED_DIFFERENT_FROM_DEFAULT);
    draftInvalid.bam_don_threshold_seconds = '1.5';
    expectSafe(
      isSettingsDraftDirty(LOADED_DIFFERENT_FROM_DEFAULT, draftInvalid),
      'invalid draft must be actionable so submit can show field error',
    );
  });

  describe('09-12: boundary matrix through buildSettingsPatch (9 keys x 5 boundaries = 45 cases)', () => {
    const cases: Array<{
      key: NumericSettingKey;
      label: string;
      raw: string;
      min: number;
      max: number;
      expectedOk: boolean;
      expectedValue?: number;
      expectedErrorCode?: 'integer' | 'range';
    }> = [];

    for (const key of SETTING_NUMERIC_KEYS) {
      const { min, max } = EXPECTED_BOUNDS[key];
      cases.push(
        {
          key,
          label: 'min',
          raw: String(min),
          min,
          max,
          expectedOk: true,
          expectedValue: min,
        },
        {
          key,
          label: 'max',
          raw: String(max),
          min,
          max,
          expectedOk: true,
          expectedValue: max,
        },
        {
          key,
          label: 'min-1',
          raw: String(min - 1),
          min,
          max,
          expectedOk: false,
          expectedErrorCode: 'range',
        },
        {
          key,
          label: 'max+1',
          raw: String(max + 1),
          min,
          max,
          expectedOk: false,
          expectedErrorCode: 'range',
        },
        {
          key,
          label: 'min+0.5',
          raw: `${min}.5`,
          min,
          max,
          expectedOk: false,
          expectedErrorCode: 'integer',
        },
      );
    }

    it('covers all 45 boundary cases via buildSettingsPatch using SYSTEM_SETTINGS schema bounds', () => {
      expectSafe(cases.length === 45, 'boundary matrix must contain exactly 45 cases');

      for (const item of cases) {
        const draft = createSettingsDraft(LOADED_DIFFERENT_FROM_DEFAULT);
        draft[item.key] = item.raw;
        const res = buildSettingsPatch(LOADED_DIFFERENT_FROM_DEFAULT, draft);

        if (item.expectedOk) {
          expectSafe(res.ok, 'valid boundary must produce ok patch');
          if (res.ok) {
            expectExactIdSet(
              Object.keys(res.patch),
              [item.key],
              'valid boundary patch must have single key',
            );
            expectSafeEqual(
              res.patch[item.key],
              item.expectedValue,
              'valid boundary must return exact number',
            );
          }
        } else {
          expectSafe(!res.ok, 'invalid boundary must fail buildSettingsPatch');
          expectSafe(
            !('patch' in res),
            'invalid buildSettingsPatch result must not contain patch property',
          );
          if (!res.ok) {
            expectExactIdSet(
              Object.keys(res.errors),
              [item.key],
              'error must attach to offending key only',
            );
            if (item.expectedErrorCode === 'range') {
              expectSafeEqual(
                res.errors[item.key],
                { code: 'range', min: item.min, max: item.max },
                'range error must carry schema min and max',
              );
            } else {
              expectSafeEqual(
                res.errors[item.key],
                { code: 'integer' },
                'decimal boundary must fail integer check without rounding',
              );
            }
          }
        }
      }
    });
  });

  it('09-12: rejects empty, decimal, comma decimal, negative, scientific notation, and non-numeric strings', () => {
    const emptyRes = validateSettingField('bam_don_threshold_seconds', '   ');
    expectSafe(!emptyRes.ok, 'empty input must fail');
    if (!emptyRes.ok) {
      expectSafeEqual(
        emptyRes.error,
        { code: 'required' },
        'empty input must return required error',
      );
    }

    const badIntegers = ['1.5', '1,5', '-1', '1e3', 'abc', '12a', '+10'];
    for (const raw of badIntegers) {
      const res = validateSettingField('auth.max_failed_logins', raw);
      expectSafe(!res.ok, 'non-integer string must fail');
      if (!res.ok) {
        expectSafeEqual(
          res.error,
          { code: 'integer' },
          'non-integer string must return integer error',
        );
      }
    }
  });

  it('09-12: buildSettingsPatch reports error on exact offending key and omits patch property', () => {
    const draft = createSettingsDraft(LOADED_DIFFERENT_FROM_DEFAULT);
    draft['auth.max_failed_logins'] = '2';
    draft['auth.session_idle_minutes'] = '1441';
    draft.bam_don_threshold_seconds = '1.5';

    const result = buildSettingsPatch(LOADED_DIFFERENT_FROM_DEFAULT, draft);
    expectSafe(!result.ok, 'draft with invalid fields must fail');
    expectSafe(!('patch' in result), 'failed buildSettingsPatch must omit patch property');
    if (!result.ok) {
      expectExactIdSet(
        Object.keys(result.errors),
        ['auth.max_failed_logins', 'auth.session_idle_minutes', 'bam_don_threshold_seconds'],
        'error keys must match offending fields',
      );
      expectSafeEqual(
        result.errors['auth.max_failed_logins'],
        { code: 'range', min: 3, max: 20 },
        'max_failed_logins must report its own bounds',
      );
      expectSafeEqual(
        result.errors['auth.session_idle_minutes'],
        { code: 'range', min: 5, max: 1440 },
        'session_idle_minutes must report its own bounds',
      );
      expectSafeEqual(
        result.errors.bam_don_threshold_seconds,
        { code: 'integer' },
        'decimal bam_don_threshold_seconds must report integer error',
      );
    }
  });
});
