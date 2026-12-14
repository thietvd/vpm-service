import {
  ApiRequestError,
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
import { DEMO_PASSWORD } from '../db/accounts';
import { DEMO_TICKETS } from '../db/seed';
import { mockDb } from '../db/store';
import { server } from '../node';

const http = createHttp({ baseUrl: 'http://localhost/api/v1' });
const VALID_PATH = 'M 12 24 L 180 60';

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
    expect(rejected.customer_review_comment).toBe('Cần bổ sung mô tả chi tiết hơn');
    expect(JSON.stringify(rejected)).not.toContain('Ghi chú nội bộ');

    await signInAs('ktv.mb2');
    const afterReject = await getTicket(http, DEMO_TICKETS.A_APPROVAL_2);
    expect(hasFieldSigns(afterReject)).toBe(true);

    await updateTicket(http, DEMO_TICKETS.A_APPROVAL_2, {
      problem_description: afterReject.problem_description ?? 'Lỗi cảm biến',
      service_details: 'Đã vệ sinh và hiệu chuẩn lại toàn bộ cụm cảm biến',
      fault_cause: afterReject.fault_cause ?? 'CLI',
      solution_status: afterReject.solution_status ?? 'SWUP',
    });
    await transitionTicket(http, DEMO_TICKETS.A_APPROVAL_2, { to: 'SOLVED' });
    const resubmitted = await transitionTicket(http, DEMO_TICKETS.A_APPROVAL_2, { to: 'APPROVAL' });
    expect(resubmitted.status).toBe('APPROVAL');
    expect(resubmitted.submission_no).toBe(2);

    await signInAs('nganhang.a');
    const bankView = await getBankTicket(http, DEMO_TICKETS.A_APPROVAL_2);
    expect('review_comment' in bankView).toBe(false);
    expect(JSON.stringify(bankView)).not.toContain('Ghi chú nội bộ');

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
    expect(activeEngSigns).toHaveLength(1);
    expect(after.completion_time).toBe(before.completion_time);
    expect(after.steps).toHaveLength(before.steps.length);
  });

  it('rejects invalid path_d and missing field signatures when bank tries to sign', async () => {
    await signInAs('nganhang.a');

    const invalidPaths = [
      '<script>alert(1)</script>',
      '',
      'M 10 20',
      'M 10 20 L 10 20',
      `M 0 0 L ${'1'.repeat(20_000)} 1`,
    ];

    for (let i = 0; i < invalidPaths.length; i += 1) {
      await expect(
        signBank(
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
        ),
      ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
    }

    // Remove ENG field sign of A_APPROVAL_1 directly in mockDb -> bank sign fails with 422, no mutation
    const db = mockDb.load();
    const target = db.tickets.find((t) => t.id === DEMO_TICKETS.A_APPROVAL_1)!;
    target.signs = target.signs.filter((s) => !(s.stage === 'SOLVED' && s.signer_type === 'ENG'));
    const signsBefore = target.signs.length;
    const stepsBefore = target.steps.length;
    mockDb.save(db);

    await expect(
      signBank(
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
      ),
    ).rejects.toMatchObject({
      status: 422,
      code: 'MISSING_SIGNATURES',
      details: { missing: ['FIELD_ENG'] },
    } satisfies Partial<ApiRequestError>);

    const dbAfter = mockDb.load();
    const targetAfter = dbAfter.tickets.find((t) => t.id === DEMO_TICKETS.A_APPROVAL_1)!;
    expect(targetAfter.signs).toHaveLength(signsBefore);
    expect(targetAfter.steps).toHaveLength(stepsBefore);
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
    expect(rejected.steps[rejected.steps.length - 1]?.note).toBeNull();
  });
});
