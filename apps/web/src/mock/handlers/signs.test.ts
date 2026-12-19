import {
  approveTicket,
  createHttp,
  getBankTicket,
  getTicket,
  login,
  rejectBankTicket,
  rejectTicket,
  saveReviewComment,
  signBank,
  signField,
  transitionTicket,
  updateTicket,
} from '@vpm/api-client';
import { hasFieldSigns } from '@vpm/ticket-rules';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { DEMO_PASSWORD } from '../db/accounts';
import { DEMO_TICKETS } from '../db/seed';
import { mockDb } from '../db/store';
import { server } from '../node';

const http = createHttp({ baseUrl: 'http://localhost/api/v1' });
const VALID_PATH = 'M 12 24 L 180 60';

/** So bằng sâu theo ngữ nghĩa toEqual (bỏ qua khóa có giá trị undefined, không phụ thuộc thứ tự khóa). */
function isDeepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    const arrA: unknown[] = a;
    const arrB: unknown[] = b;
    for (let i = 0; i < arrA.length; i += 1) {
      const hasA = Object.prototype.hasOwnProperty.call(arrA, i);
      const hasB = Object.prototype.hasOwnProperty.call(arrB, i);
      const valA = hasA ? arrA[i] : undefined;
      const valB = hasB ? arrB[i] : undefined;
      if (hasA !== hasB && (valA !== undefined || valB !== undefined)) return false;
      if (!isDeepEqual(valA, valB)) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(objB, key) &&
      objB[key] !== undefined &&
      isDeepEqual(objA[key], objB[key]),
  );
}

function isErrorWithStatusCode(error: unknown, status: number, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    'code' in error &&
    error.status === status &&
    error.code === code
  );
}

async function signInAs(username: string): Promise<void> {
  const { user } = await login(http, { username, password: DEMO_PASSWORD });
  http.setCsrfToken(user.csrf_token);
}

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  http.setCsrfToken(null);
});

afterAll(() => {
  server.close();
});

describe('MSW signatures and approvals handlers', () => {
  it('bank signs A_APPROVAL_1 -> SUCCESS and COORD sees SUCCESS step', async () => {
    await signInAs('nganhang.a');
    const signed = await signBank(
      http,
      DEMO_TICKETS.A_APPROVAL_1,
      {
        stage: 'APPROVAL',
        signer_type: 'CUSTOMER',
        signer_name: 'Đại diện Ngân hàng A',
        signer_position: 'Quản lý dịch vụ',
        signer_phone: '09xx xxx 105',
        path_d: VALID_PATH,
        satisfaction: null,
      },
      'idem-a1-sign',
    );
    expect(signed.status).toBe('SUCCESS');
    expect(signed.satisfaction).toBeNull();
    expect('review_comment' in signed).toBe(false);

    await signInAs('dieuphoi.mb');
    const detail = await getTicket(http, DEMO_TICKETS.A_APPROVAL_1);
    expect(detail.status).toBe('SUCCESS');
    expect(detail.steps[detail.steps.length - 1]?.status).toBe('SUCCESS');
  });

  it('rejects A_APPROVAL_2 keeping field signs, KTV resubmits without re-signing, bank never sees review_comment', async () => {
    await signInAs('dieuphoi.mb');
    await saveReviewComment(http, DEMO_TICKETS.A_APPROVAL_2, {
      review_comment: 'Ghi chú nội bộ chỉ điều phối thấy',
    });

    await signInAs('nganhang.a');
    const rejected = await rejectBankTicket(http, DEMO_TICKETS.A_APPROVAL_2, {
      comment: 'Cần bổ sung mô tả chi tiết hơn',
    });
    expect(rejected.status).toBe('REJECTED');
    expectSafe(
      rejected.customer_review_comment === 'Cần bổ sung mô tả chi tiết hơn',
      'Rejected ticket must keep customer_review_comment',
    );
    expectSafe(
      !JSON.stringify(rejected).includes('Ghi chú nội bộ'),
      'Rejected bank response must not leak internal review comment',
    );

    await signInAs('ktv.mb2');
    const afterReject = await getTicket(http, DEMO_TICKETS.A_APPROVAL_2);
    expect(hasFieldSigns(afterReject)).toBe(true);

    await updateTicket(http, DEMO_TICKETS.A_APPROVAL_2, {
      problem_description: afterReject.problem_description ?? 'Lỗi cảm biến',
      service_details: 'Đã vệ sinh và hiệu chuẩn lại toàn bộ cụm cảm biến',
      fault_cause: afterReject.fault_cause ?? 'CLI',
      solution_status: afterReject.solution_status ?? 'SWUP',
    });
    const afterRecomplete = await transitionTicket(http, DEMO_TICKETS.A_APPROVAL_2, {
      to: 'SOLVED',
    });
    const logCountBeforeSubmit = afterRecomplete.log.length;
    const prevSubmittedAt = afterRecomplete.submitted_at;
    const resubmitted = await transitionTicket(http, DEMO_TICKETS.A_APPROVAL_2, { to: 'APPROVAL' });
    expect(resubmitted.status).toBe('APPROVAL');
    expect(resubmitted.submission_no).toBe(2);
    const submitNewLogs = resubmitted.log.slice(logCountBeforeSubmit);
    const expectedSubmitLogs = [
      { field: 'status', old_value: 'SOLVED', new_value: 'APPROVAL' },
      { field: 'submission_no', old_value: '1', new_value: '2' },
      { field: 'submitted_at', old_value: prevSubmittedAt, new_value: resubmitted.submitted_at },
    ];
    expectSafe(
      expectedSubmitLogs.every((expected) =>
        submitNewLogs.some(
          (entry) =>
            entry !== null &&
            typeof entry === 'object' &&
            'field' in entry &&
            'old_value' in entry &&
            'new_value' in entry &&
            entry.field === expected.field &&
            entry.old_value === expected.old_value &&
            entry.new_value === expected.new_value,
        ),
      ),
      'Resubmit audit logs must contain status, submission_no, and submitted_at transitions',
    );

    await signInAs('nganhang.a');
    const bankView = await getBankTicket(http, DEMO_TICKETS.A_APPROVAL_2);
    expect('review_comment' in bankView).toBe(false);
    expectSafe(
      !JSON.stringify(bankView).includes('Ghi chú nội bộ'),
      'Bank view must not leak internal review comment',
    );

    const finalSigned = await signBank(
      http,
      DEMO_TICKETS.A_APPROVAL_2,
      {
        stage: 'APPROVAL',
        signer_type: 'CUSTOMER',
        signer_name: 'Đại diện Ngân hàng A',
        signer_position: 'Quản lý dịch vụ',
        signer_phone: '09xx xxx 105',
        path_d: VALID_PATH,
      },
      'idem-a2-sign',
    );
    expect(finalSigned.status).toBe('SUCCESS');
  });

  it('re-signing field at REJECTED invalidates previous same-type signature without changing timestamps', async () => {
    await signInAs('ktv.mb2');
    const before = await getTicket(http, DEMO_TICKETS.REJECTED_1);
    const oldEngSign = before.signs.find(
      (s) => s.stage === 'SOLVED' && s.signer_type === 'ENG' && s.invalidated_at === null,
    );
    expect(oldEngSign).toBeDefined();

    const after = await signField(
      http,
      DEMO_TICKETS.REJECTED_1,
      {
        stage: 'SOLVED',
        signer_type: 'ENG',
        path_d: 'M 20 30 L 140 80',
      },
      'idem-resign-1',
    );

    const invalidatedOld = after.signs.find((s) => s.id === oldEngSign!.id);
    expect(invalidatedOld?.invalidated_at).not.toBeNull();
    const activeEngSigns = after.signs.filter(
      (s) => s.stage === 'SOLVED' && s.signer_type === 'ENG' && s.invalidated_at === null,
    );
    expectSafe(
      activeEngSigns.length === 1,
      'Ticket must have exactly one active ENG field sign after re-signing',
    );
    expect(after.completion_time).toBe(before.completion_time);
    expectSafe(
      after.steps.length === before.steps.length,
      'Re-signing field at REJECTED must not add extra steps',
    );
  });

  it('rejects invalid path_d and missing field signatures when bank tries to sign', async () => {
    await signInAs('nganhang.a');

    const invalidPaths = [
      '<script>alert(1)</script>',
      '',
      'M 10 20',
      'M 10 20 L 10 20',
      'M 0 0 L - 10 10',
      'Z M 0 0 L 10 10',
      // Exactly 20,001 chars via trailing spaces (must reject raw length before trim)
      `M 0 0 L 10 10${' '.repeat(20_001 - 13)}`,
      // Exactly 20,001 chars of valid tokens (6 + 3331*6 + 9 = 20,001)
      `M 0 0 ${'L 1 1 '.repeat(3331)}L 100 100`,
    ];
    expect(invalidPaths[6]!.length).toBe(20_001);
    expect(invalidPaths[7]!.length).toBe(20_001);

    for (let i = 0; i < invalidPaths.length; i += 1) {
      const snapBefore = mockDb.load();
      let badPathThrew = false;
      let badPathMatched = false;
      try {
        await signBank(
          http,
          DEMO_TICKETS.A_APPROVAL_1,
          {
            stage: 'APPROVAL',
            signer_type: 'CUSTOMER',
            signer_name: 'Đại diện Ngân hàng A',
            signer_position: 'Trưởng phòng',
            signer_phone: '09xx xxx 105',
            path_d: invalidPaths[i]!,
          },
          `idem-bad-path-${i}`,
        );
      } catch (error) {
        badPathThrew = true;
        badPathMatched = isErrorWithStatusCode(error, 400, 'VALIDATION_FAILED');
      }
      expectSafe(
        badPathThrew && badPathMatched,
        'Invalid path_d signBank must reject with 400 VALIDATION_FAILED',
      );
      expectSafe(
        isDeepEqual(mockDb.load(), snapBefore),
        'Invalid path_d signBank must not mutate mockDb',
      );
    }

    // Valid path of exact 20,000-char boundary passes validation (tested on A_APPROVAL_2)
    const logCountBeforeBankSign = mockDb
      .load()
      .tickets.find((t) => t.id === DEMO_TICKETS.A_APPROVAL_2)!.log.length;
    const boundaryPrefix = 'M 0 0 L 10 10';
    const exact20k = `${boundaryPrefix}${' L 20 20'.repeat(Math.floor((20_000 - boundaryPrefix.length) / 8))}`;
    const padded20k = `${exact20k}${' '.repeat(20_000 - exact20k.length)}`;
    expect(padded20k.length).toBe(20_000);
    const signed20k = await signBank(
      http,
      DEMO_TICKETS.A_APPROVAL_2,
      {
        stage: 'APPROVAL',
        signer_type: 'CUSTOMER',
        signer_name: 'Đại diện Ngân hàng A',
        signer_position: 'Trưởng phòng',
        signer_phone: '09xx xxx 105',
        path_d: padded20k,
        satisfaction: 2,
        customer_review_comment: 'Hoàn tất biên bản 20k',
      },
      'idem-exact-20k-path',
    );
    expect(signed20k.status).toBe('SUCCESS');

    // Verify ONLY the newly appended field-level audit log entries and their exact old/new values (without path_d)
    await signInAs('dieuphoi.mb');
    const detail20k = await getTicket(http, DEMO_TICKETS.A_APPROVAL_2);
    const approvalSign = detail20k.signs.find(
      (s) => s.stage === 'APPROVAL' && s.signer_type === 'CUSTOMER' && s.invalidated_at === null,
    );
    expect(approvalSign).toBeDefined();
    const newBankLogs = detail20k.log.slice(logCountBeforeBankSign);
    expectSafe(newBankLogs.length === 5, 'Valid 20k bank sign must append 5 audit log entries');
    const expectedBankLogs = [
      {
        field: 'sign',
        old_value: null,
        new_value: `APPROVAL:CUSTOMER:${approvalSign!.id}`,
      },
      {
        field: 'status',
        old_value: 'APPROVAL',
        new_value: 'SUCCESS',
      },
      {
        field: 'approved_at',
        old_value: null,
        new_value: detail20k.approved_at,
      },
      {
        field: 'satisfaction',
        old_value: null,
        new_value: '2',
      },
      {
        field: 'customer_review_comment',
        old_value: null,
        new_value: 'Hoàn tất biên bản 20k',
      },
    ];
    expectSafe(
      newBankLogs.length === expectedBankLogs.length &&
        expectedBankLogs.every((expected, index) => {
          const entry = newBankLogs[index];
          return (
            entry !== undefined &&
            entry.field === expected.field &&
            entry.old_value === expected.old_value &&
            entry.new_value === expected.new_value
          );
        }),
      'Bank sign audit logs must match exact expected sequence of field changes',
    );
    expectSafe(
      !JSON.stringify(newBankLogs).includes('M 0 0 L 10 10'),
      'Bank sign audit logs must not store signature path_d',
    );

    await signInAs('nganhang.a');

    // Remove ENG field sign of A_APPROVAL_1 directly in mockDb -> bank sign fails with 422, no mutation
    const db = mockDb.load();
    const target = db.tickets.find((t) => t.id === DEMO_TICKETS.A_APPROVAL_1)!;
    target.signs = target.signs.filter((s) => !(s.stage === 'SOLVED' && s.signer_type === 'ENG'));
    const signsBefore = target.signs.length;
    const stepsBefore = target.steps.length;
    mockDb.save(db);

    let missingEngThrew = false;
    let missingEngMatched = false;
    try {
      await signBank(
        http,
        DEMO_TICKETS.A_APPROVAL_1,
        {
          stage: 'APPROVAL',
          signer_type: 'CUSTOMER',
          signer_name: 'Đại diện Ngân hàng A',
          signer_position: 'Trưởng phòng',
          signer_phone: '09xx xxx 105',
          path_d: VALID_PATH,
        },
        'idem-missing-eng-sign',
      );
    } catch (error) {
      missingEngThrew = true;
      missingEngMatched =
        isErrorWithStatusCode(error, 422, 'MISSING_SIGNATURES') &&
        typeof error === 'object' &&
        error !== null &&
        'details' in error &&
        typeof error.details === 'object' &&
        error.details !== null &&
        'missing' in error.details &&
        Array.isArray(error.details.missing) &&
        error.details.missing.length === 1 &&
        Object.prototype.hasOwnProperty.call(error.details.missing, 0) &&
        error.details.missing[0] === 'FIELD_ENG';
    }
    expectSafe(
      missingEngThrew && missingEngMatched,
      'Bank sign without ENG field sign must reject with 422 MISSING_SIGNATURES',
    );

    const dbAfter = mockDb.load();
    const targetAfter = dbAfter.tickets.find((t) => t.id === DEMO_TICKETS.A_APPROVAL_1)!;
    expectSafe(
      targetAfter.signs.length === signsBefore,
      'Failed bank sign due to missing ENG sign must not change signs count',
    );
    expectSafe(
      targetAfter.steps.length === stepsBefore,
      'Failed bank sign due to missing ENG sign must not change steps count',
    );
    expect(targetAfter.status).toBe('APPROVAL');
  });

  it('COORD approves B_APPROVAL with satisfaction=4 and rejects C_APPROVAL without reason', async () => {
    await signInAs('dieuphoi.mb');

    const approved = await approveTicket(http, DEMO_TICKETS.B_APPROVAL, {
      satisfaction: 4,
    });
    expect(approved.status).toBe('SUCCESS');
    expect(approved.satisfaction).toBe(4);

    const rejected = await rejectTicket(http, DEMO_TICKETS.C_APPROVAL, {});
    expect(rejected.status).toBe('REJECTED');
    expectSafe(
      rejected.steps[rejected.steps.length - 1]?.note === null,
      'COORD reject without reason must record null step note',
    );
  });

  it('replays matching bank sign by Idempotency-Key after SUCCESS while rejecting mismatched payload (409) and new key (404)', async () => {
    await signInAs('nganhang.a');

    const payload = {
      stage: 'APPROVAL' as const,
      signer_type: 'CUSTOMER' as const,
      signer_name: 'Đại diện Ngân hàng A',
      signer_position: 'Trưởng phòng',
      signer_phone: '09xx xxx 105',
      path_d: VALID_PATH,
    };

    const first = await signBank(http, DEMO_TICKETS.A_APPROVAL_1, payload, 'idem-bank-replay-1');
    expect(first.status).toBe('SUCCESS');

    // Same signer, same Idempotency-Key, same payload -> idempotent replay returns 201 BankTicketView
    const replayed = await signBank(http, DEMO_TICKETS.A_APPROVAL_1, payload, 'idem-bank-replay-1');
    expect(replayed.status).toBe('SUCCESS');
    expect(replayed.id).toBe(DEMO_TICKETS.A_APPROVAL_1);

    // Same Idempotency-Key, different payload -> 409 CONFLICT
    let conflictThrew = false;
    let conflictMatched = false;
    try {
      await signBank(
        http,
        DEMO_TICKETS.A_APPROVAL_1,
        { ...payload, signer_name: 'Tên khác' },
        'idem-bank-replay-1',
      );
    } catch (error) {
      conflictThrew = true;
      conflictMatched = isErrorWithStatusCode(error, 409, 'CONFLICT');
    }
    expectSafe(
      conflictThrew && conflictMatched,
      'Reused Idempotency-Key with different payload must reject with 409 CONFLICT',
    );

    // New Idempotency-Key after SUCCESS -> 404 NOT_FOUND (out of scope)
    let notFoundThrew = false;
    let notFoundMatched = false;
    try {
      await signBank(http, DEMO_TICKETS.A_APPROVAL_1, payload, 'idem-bank-new-key-after-success');
    } catch (error) {
      notFoundThrew = true;
      notFoundMatched = isErrorWithStatusCode(error, 404, 'NOT_FOUND');
    }
    expectSafe(
      notFoundThrew && notFoundMatched,
      'New Idempotency-Key after SUCCESS must reject with 404 NOT_FOUND',
    );
  });
});
