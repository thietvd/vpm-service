import { ApiRequestError } from '@vpm/api-client';
import { afterEach, describe, it } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { expectSafeEqual } from '../../test/helpers/safe-expect';
import { mapApiErrorToForm } from './form-errors';
import i18next from './index';

afterEach(async () => {
  await i18next.changeLanguage('vi');
});

describe('mapApiErrorToForm (KC-16, F3, T1)', () => {
  it('KC-16: maps matching fields, indexed paths, non-matching fields, codeToField, unknown codes, 429 lock timeout, 409 user_id (even with codeToField.CONFLICT), 409 valid field control, and vi/en switch without leaking raw details/id/message', async () => {
    const fields = ['name', 'parent_id', 'members.0.user_id', 'all_stations'] as const;
    const codeToField = {
      STATION_CYCLE: 'parent_id',
      ADMIN_REQUIRES_ALL_STATIONS: 'all_stations',
      CONFLICT: 'name',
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
    expectSafeEqual(
      res1.fieldErrors,
      { name: tVi('errors:VALIDATION_FAILED') },
      'matching details.field must map to translated field error',
    );
    expectSafe(res1.general === null, 'matching details.field must leave general null');
    expectSafe(
      !res1.fieldErrors['name']?.includes('Raw message'),
      'field error must not leak raw API message',
    );

    // 2. Indexed path in details.issues matching fields -> mapped to fieldErrors
    const indexedErr = new ApiRequestError(422, 'TEAM_MEMBER_OUT_OF_SCOPE', 'Member 999 invalid', {
      issues: [{ path: ['members', 0, 'user_id'] }],
    });
    const res2 = mapApiErrorToForm(tVi, indexedErr, { fields, codeToField });
    expectSafeEqual(
      res2.fieldErrors,
      { 'members.0.user_id': tVi('errors:TEAM_MEMBER_OUT_OF_SCOPE') },
      'indexed details.issues path must map to translated field error',
    );
    expectSafe(res2.general === null, 'indexed field error must leave general null');
    expectSafe(
      !res2.fieldErrors['members.0.user_id']?.includes('999'),
      'indexed field error must not leak raw id',
    );

    // 3. Path NOT in fields -> falls back to general (not placed in fieldErrors)
    const unmappedFieldErr = new ApiRequestError(422, 'VALIDATION_FAILED', 'Bad hidden field', {
      field: 'hidden_secret_field',
    });
    const res3 = mapApiErrorToForm(tVi, unmappedFieldErr, { fields, codeToField });
    expectSafeEqual(res3.fieldErrors, {}, 'unmapped field must not populate fieldErrors');
    expectSafe(
      res3.general === tVi('errors:VALIDATION_FAILED'),
      'unmapped field must fall back to translated general error',
    );
    expectSafe(
      !res3.general?.includes('hidden_secret_field') && !res3.general?.includes('Bad hidden'),
      'unmapped field fallback must not leak raw field name or message',
    );

    // 4. codeToField maps error without details.field to configured field
    const cycleErr = new ApiRequestError(422, 'STATION_CYCLE', 'Cycle on station 77');
    const res4 = mapApiErrorToForm(tVi, cycleErr, { fields, codeToField });
    expectSafeEqual(
      res4.fieldErrors,
      { parent_id: tVi('errors:STATION_CYCLE') },
      'codeToField must map non-409 code to configured visible field',
    );
    expectSafe(res4.general === null, 'codeToField match must leave general null');

    // 5. Unknown error code -> errors:UNKNOWN, never leaks raw message/code/details
    const unknownErr = new ApiRequestError(400, 'UNRECOGNIZED_BACKEND_CODE', 'Sensitive trace 88', {
      extra: 'internal-detail',
    });
    const res5 = mapApiErrorToForm(tVi, unknownErr, { fields, codeToField });
    expectSafeEqual(res5.fieldErrors, {}, 'unknown code must not populate fieldErrors');
    expectSafe(
      res5.general === tVi('errors:UNKNOWN'),
      'unknown code must translate to errors:UNKNOWN',
    );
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
    expectSafeEqual(res6.fieldErrors, {}, '429 LOCK_TIMEOUT must not populate fieldErrors');
    expectSafe(
      res6.general === tVi('errors:LOCK_TIMEOUT'),
      '429 LOCK_TIMEOUT must translate to errors:LOCK_TIMEOUT',
    );
    expectSafe(
      res6.general !== tVi('errors:RATE_LIMITED') && !res6.general?.includes('55'),
      '429 LOCK_TIMEOUT must use LOCK_TIMEOUT translation without leaking details',
    );

    // 7. 409 CONFLICT with only details.user_id -> goes to general even when codeToField maps CONFLICT to visible field
    const conflictErr = new ApiRequestError(409, 'CONFLICT', 'User 847291 is already assigned', {
      user_id: 847291,
    });
    const res7 = mapApiErrorToForm(tVi, conflictErr, { fields, codeToField });
    expectSafeEqual(
      res7.fieldErrors,
      {},
      '409 conflict with only details.user_id must not map to fieldErrors even when codeToField.CONFLICT is set',
    );
    expectSafe(
      res7.general === tVi('errors:CONFLICT'),
      '409 conflict with only details.user_id must map to general in vi',
    );
    expectSafe(
      res7.general !== null &&
        !res7.general.includes('847291') &&
        !res7.general.includes('already assigned'),
      '409 conflict with details.user_id must stay in general without leaking id or message',
    );

    // 7b. Control: 409 CONFLICT with valid details.field in fields still maps to fieldErrors
    const conflictWithFieldErr = new ApiRequestError(409, 'CONFLICT', 'Duplicate name 991', {
      field: 'name',
    });
    const resConflictField = mapApiErrorToForm(tVi, conflictWithFieldErr, { fields, codeToField });
    expectSafeEqual(
      resConflictField.fieldErrors,
      { name: tVi('errors:CONFLICT') },
      '409 conflict with valid details.field must still map to fieldErrors',
    );
    expectSafe(
      resConflictField.general === null,
      '409 conflict with valid details.field must leave general null',
    );

    // 8. Re-evaluating same raw error after switching vi <-> en translates dynamically
    await i18next.changeLanguage('en');
    const resEn = mapApiErrorToForm(tEn, cycleErr, { fields, codeToField });
    const resConflictEn = mapApiErrorToForm(tEn, conflictErr, { fields, codeToField });
    expectSafeEqual(
      resEn.fieldErrors,
      { parent_id: tEn('errors:STATION_CYCLE') },
      'English re-evaluation must map codeToField to parent_id',
    );
    expectSafeEqual(
      resConflictEn.fieldErrors,
      {},
      '409 conflict with only details.user_id must stay out of fieldErrors in en',
    );
    expectSafe(
      resConflictEn.general === tEn('errors:CONFLICT'),
      '409 conflict with only details.user_id must map to general in en',
    );
    expectSafe(
      resConflictEn.general !== null &&
        !resConflictEn.general.includes('847291') &&
        !resConflictEn.general.includes('already assigned'),
      'English 409 conflict must not leak id or raw message',
    );
    expectSafe(
      resEn.fieldErrors['parent_id'] !== res4.fieldErrors['parent_id'] &&
        resConflictEn.general !== res7.general,
      'switching vi <-> en must produce distinct localized messages from the same raw error',
    );
  });
});
