import { ApiRequestError } from '@vpm/api-client';
import { afterEach, describe, expect, it } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { mapApiErrorToForm } from './form-errors';
import i18next from './index';

afterEach(async () => {
  await i18next.changeLanguage('vi');
});

describe('mapApiErrorToForm (KC-16)', () => {
  it('KC-16: maps matching fields, indexed paths, non-matching fields, codeToField, unknown codes, 429 lock timeout, 409 user_id, and vi/en switch without leaking raw details/id/message', async () => {
    const fields = ['name', 'parent_id', 'members.0.user_id', 'all_stations'] as const;
    const codeToField = {
      STATION_CYCLE: 'parent_id',
      ADMIN_REQUIRES_ALL_STATIONS: 'all_stations',
    } as const;

    const tVi = i18next.getFixedT('vi');
    const tEn = i18next.getFixedT('en');

    // 1. details.field in fields -> mapped to fieldErrors, general=null
    const fieldErr = new ApiRequestError(
      422,
      'VALIDATION_FAILED',
      'Raw message should never appear',
      { field: 'name' },
    );
    const res1 = mapApiErrorToForm(tVi, fieldErr, { fields, codeToField });
    expect(res1.fieldErrors).toEqual({ name: tVi('errors:VALIDATION_FAILED') });
    expect(res1.general).toBeNull();
    expectSafe(
      !res1.fieldErrors['name']?.includes('Raw message'),
      'field error must not leak raw API message',
    );

    // 2. Indexed path in details.issues matching fields -> mapped to fieldErrors
    const indexedErr = new ApiRequestError(422, 'TEAM_MEMBER_OUT_OF_SCOPE', 'Member 999 invalid', {
      issues: [{ path: ['members', 0, 'user_id'] }],
    });
    const res2 = mapApiErrorToForm(tVi, indexedErr, { fields, codeToField });
    expect(res2.fieldErrors).toEqual({
      'members.0.user_id': tVi('errors:TEAM_MEMBER_OUT_OF_SCOPE'),
    });
    expect(res2.general).toBeNull();
    expectSafe(
      !res2.fieldErrors['members.0.user_id']?.includes('999'),
      'indexed field error must not leak raw id',
    );

    // 3. Path NOT in fields -> falls back to general (not placed in fieldErrors)
    const unmappedFieldErr = new ApiRequestError(422, 'VALIDATION_FAILED', 'Bad hidden field', {
      field: 'hidden_secret_field',
    });
    const res3 = mapApiErrorToForm(tVi, unmappedFieldErr, { fields, codeToField });
    expect(res3.fieldErrors).toEqual({});
    expect(res3.general).toBe(tVi('errors:VALIDATION_FAILED'));
    expectSafe(
      !res3.general?.includes('hidden_secret_field') && !res3.general?.includes('Bad hidden'),
      'unmapped field fallback must not leak raw field name or message',
    );

    // 4. codeToField maps error without details.field to configured field
    const cycleErr = new ApiRequestError(422, 'STATION_CYCLE', 'Cycle on station 77');
    const res4 = mapApiErrorToForm(tVi, cycleErr, { fields, codeToField });
    expect(res4.fieldErrors).toEqual({ parent_id: tVi('errors:STATION_CYCLE') });
    expect(res4.general).toBeNull();

    // 5. Unknown error code -> errors:UNKNOWN, never leaks raw message/code/details
    const unknownErr = new ApiRequestError(400, 'UNRECOGNIZED_BACKEND_CODE', 'Sensitive trace 88', {
      extra: 'internal-detail',
    });
    const res5 = mapApiErrorToForm(tVi, unknownErr, { fields, codeToField });
    expect(res5.fieldErrors).toEqual({});
    expect(res5.general).toBe(tVi('errors:UNKNOWN'));
    expectSafe(
      res5.general !== null &&
        !res5.general.includes('UNRECOGNIZED_BACKEND_CODE') &&
        !res5.general.includes('Sensitive trace') &&
        !res5.general.includes('internal-detail'),
      'unknown code must translate to errors:UNKNOWN without leaking details or message',
    );

    // 6. 429 RATE_LIMITED with reason=LOCK_TIMEOUT -> errors:LOCK_TIMEOUT
    const lockTimeoutErr = new ApiRequestError(429, 'RATE_LIMITED', 'Lock timed out on row 55', {
      reason: 'LOCK_TIMEOUT',
    });
    const res6 = mapApiErrorToForm(tVi, lockTimeoutErr, { fields, codeToField });
    expect(res6.fieldErrors).toEqual({});
    expect(res6.general).toBe(tVi('errors:LOCK_TIMEOUT'));
    expectSafe(
      res6.general !== tVi('errors:RATE_LIMITED') && !res6.general?.includes('55'),
      '429 LOCK_TIMEOUT must use LOCK_TIMEOUT translation without leaking details',
    );

    // 7. 409 CONFLICT with only details.user_id -> goes to general, never leaks user_id or message
    const conflictErr = new ApiRequestError(409, 'CONFLICT', 'User 847291 is already assigned', {
      user_id: 847291,
    });
    const res7 = mapApiErrorToForm(tVi, conflictErr, { fields, codeToField });
    expect(res7.fieldErrors).toEqual({});
    expect(res7.general).toBe(tVi('errors:CONFLICT'));
    expectSafe(
      res7.general !== null &&
        !res7.general.includes('847291') &&
        !res7.general.includes('already assigned'),
      '409 conflict with details.user_id must stay in general without leaking id or message',
    );

    // 8. Re-evaluating same raw error after switching vi <-> en translates dynamically
    await i18next.changeLanguage('en');
    const resEn = mapApiErrorToForm(tEn, cycleErr, { fields, codeToField });
    const resConflictEn = mapApiErrorToForm(tEn, conflictErr, { fields, codeToField });
    expect(resEn.fieldErrors).toEqual({ parent_id: tEn('errors:STATION_CYCLE') });
    expect(resConflictEn.general).toBe(tEn('errors:CONFLICT'));
    expectSafe(
      resEn.fieldErrors['parent_id'] !== res4.fieldErrors['parent_id'] &&
        resConflictEn.general !== res7.general,
      'switching vi <-> en must produce distinct localized messages from the same raw error',
    );
  });
});
