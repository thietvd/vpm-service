import {
  ApiRequestError,
  addPart,
  addPhoto,
  approveTicket,
  assignTicket,
  createHttp,
  createTicket,
  deletePart,
  deletePhoto,
  getTicket,
  listMyTickets,
  listTicketReports,
  listTickets,
  login,
  saveReviewComment,
  signBank,
  signField,
  transitionTicket,
  updateTicket,
} from '@vpm/api-client';
import { simulateEmail } from '@vpm/api-client/demo';
import { TICKET_TYPE } from '@vpm/shared';
import { PROCESS_FIELDS } from '@vpm/ticket-rules';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEMO_PASSWORD } from '../db/accounts';
import { DEMO_EQUIPMENT, DEMO_TICKETS } from '../db/seed';
import { getDeadline } from '../db/selectors';
import { mockDb } from '../db/store';
import { server } from '../node';

const http = createHttp({ baseUrl: 'http://localhost/api/v1' });
const VALID_PATH = 'M 10 20 L 120 45 L 220 35';
const FIXED_TIME = new Date('2026-12-14T15:00:00+07:00');

async function signInAs(username: string): Promise<void> {
  const { user } = await login(http, { username, password: DEMO_PASSWORD });
  http.setCsrfToken(user.csrf_token);
}

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  vi.useRealTimers();
  server.resetHandlers();
  http.setCsrfToken(null);
});

afterAll(() => {
  server.close();
});

describe('MSW tickets handlers and business rules', () => {
  it('completes full BOTH lifecycle NEW -> ... -> SUCCESS with 9 steps', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_TIME);

    await signInAs('dieuphoi.mb');
    const created = await createTicket(
      http,
      {
        equipment_id: DEMO_EQUIPMENT.A_VTM,
        contact_name: 'Cán bộ chi nhánh mẫu',
        contact_phone: '09xx xxx 120',
        ticket_type: TICKET_TYPE.CORRECTIVE,
        fault_description: 'Màn hình cảm ứng phản hồi chậm',
        tower: 'LEFT',
        source: 'MANUAL',
      },
      'idem-full-1',
    );
    expect(created.status).toBe('NEW');
    expect(created.source).toBe('MANUAL');
    expect(created.station_id).toBe(1);

    const assigned = await assignTicket(http, created.id, { engineer_id: 3 });
    expect(assigned.status).toBe('ASSIGN');

    await signInAs('ktv.mb1');
    await transitionTicket(http, created.id, { to: 'RECEIVING' });
    await transitionTicket(http, created.id, { to: 'STARTOFF' });
    await transitionTicket(http, created.id, { to: 'ARRIVED' });
    await transitionTicket(http, created.id, { to: 'SOLVING' });

    // Completing without fields -> 422 MISSING_FIELDS
    await expect(transitionTicket(http, created.id, { to: 'SOLVED' })).rejects.toMatchObject({
      status: 422,
      code: 'MISSING_FIELDS',
      details: { fields: [...PROCESS_FIELDS] },
    } satisfies Partial<ApiRequestError>);

    await updateTicket(http, created.id, {
      problem_description: 'Cảm ứng lệch tọa độ',
      service_details: 'Hiệu chuẩn màn hình và kiểm tra kết nối',
      fault_cause: 'TAC',
      solution_status: 'SWUP',
    });

    const solved = await transitionTicket(http, created.id, { to: 'SOLVED' });
    expect(solved.status).toBe('SOLVED');

    // Submitting without field signs -> 422 MISSING_SIGNATURES
    await expect(transitionTicket(http, created.id, { to: 'APPROVAL' })).rejects.toMatchObject({
      status: 422,
      code: 'MISSING_SIGNATURES',
      // BOTH: chỉ thiếu chữ ký KTV; chữ ký cán bộ chi nhánh tại chỗ là tùy chọn (đổi luồng 15/12/2026).
      details: { missing: ['FIELD_ENG'] },
    } satisfies Partial<ApiRequestError>);

    const afterEngSign = await signField(
      http,
      created.id,
      {
        stage: 'SOLVED',
        signer_type: 'ENG',
        path_d: VALID_PATH,
      },
      'idem-sign-eng-1',
    );
    expect(afterEngSign.steps).toHaveLength(7);

    await signField(
      http,
      created.id,
      {
        stage: 'SOLVED',
        signer_type: 'CUSTOMER',
        signer_name: 'Cán bộ giao dịch 01',
        signer_position: 'Giao dịch viên',
        signer_phone: '09xx xxx 201',
        path_d: VALID_PATH,
      },
      'idem-sign-cust-1',
    );

    const submitted = await transitionTicket(http, created.id, { to: 'APPROVAL' });
    expect(submitted.status).toBe('APPROVAL');
    expect(submitted.submission_no).toBe(1);

    // COORD cannot approve BOTH, can save review comment without changing status or steps
    await signInAs('dieuphoi.mb');
    await expect(approveTicket(http, created.id, { satisfaction: 2 })).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      details: { reason: 'ROLE_NOT_ALLOWED' },
    } satisfies Partial<ApiRequestError>);

    const commented = await saveReviewComment(http, created.id, {
      review_comment: 'Biên bản rõ ràng, đủ ảnh hiện trường',
    });
    expect(commented.status).toBe('APPROVAL');
    expect(commented.steps).toHaveLength(8);

    // Bank signs -> SUCCESS
    await signInAs('nganhang.a');
    const signed = await signBank(
      http,
      created.id,
      {
        stage: 'APPROVAL',
        signer_type: 'CUSTOMER',
        signer_name: 'Đại diện Ngân hàng A',
        signer_position: 'Trưởng phòng vận hành',
        signer_phone: '09xx xxx 105',
        path_d: VALID_PATH,
        satisfaction: 1,
      },
      'idem-bank-sign-1',
    );
    expect(signed.status).toBe('SUCCESS');

    await signInAs('dieuphoi.mb');
    const finalDetail = await getTicket(http, created.id);
    expect(finalDetail.status).toBe('SUCCESS');
    expect(finalDetail.steps).toHaveLength(9);
  });

  it('BOTH: KTV submits with only the ENG sign, branch officer absent; bank signs on web -> SUCCESS', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_TIME);

    await signInAs('dieuphoi.mb');
    const created = await createTicket(
      http,
      {
        equipment_id: DEMO_EQUIPMENT.A_VTM,
        contact_name: 'Cán bộ chi nhánh mẫu',
        contact_phone: '09xx xxx 120',
        ticket_type: TICKET_TYPE.CORRECTIVE,
        fault_description: 'Khay trả tiền báo kẹt',
        tower: 'LEFT',
        source: 'MANUAL',
      },
      'idem-officer-absent-1',
    );
    await assignTicket(http, created.id, { engineer_id: 3 });

    await signInAs('ktv.mb1');
    for (const to of ['RECEIVING', 'STARTOFF', 'ARRIVED', 'SOLVING'] as const) {
      await transitionTicket(http, created.id, { to });
    }
    await updateTicket(http, created.id, {
      problem_description: 'Kẹt tiền',
      service_details: 'Vệ sinh cảm biến khay trả tiền',
      fault_cause: 'TAC',
      solution_status: 'SWUP',
    });
    await transitionTicket(http, created.id, { to: 'SOLVED' });
    await signField(
      http,
      created.id,
      { stage: 'SOLVED', signer_type: 'ENG', path_d: VALID_PATH },
      'idem-officer-absent-eng',
    );

    const submitted = await transitionTicket(http, created.id, { to: 'APPROVAL' });
    expect(submitted.status).toBe('APPROVAL');
    expect(
      submitted.signs.some(
        (s) => s.stage === 'SOLVED' && s.signer_type === 'CUSTOMER' && s.invalidated_at === null,
      ),
    ).toBe(false);

    await signInAs('nganhang.a');
    const signed = await signBank(
      http,
      created.id,
      {
        stage: 'APPROVAL',
        signer_type: 'CUSTOMER',
        signer_name: 'Cán bộ chi nhánh mẫu',
        signer_position: 'Giao dịch viên',
        signer_phone: '09xx xxx 120',
        path_d: VALID_PATH,
        satisfaction: 1,
      },
      'idem-officer-absent-bank',
    );
    expect(signed.status).toBe('SUCCESS');
  });

  it('enforces endpoint permissions, transition conflicts, and B10 REJECTED->ASSIGN block', async () => {
    await signInAs('ktv.mb1');
    const my = await listMyTickets(http);
    const assignTicketItem = my.items.find((t) => t.status === 'ASSIGN');
    expect(assignTicketItem).toBeDefined();

    const snap1 = mockDb.load();
    await expect(
      assignTicket(http, assignTicketItem!.id, { engineer_id: 3 }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    } satisfies Partial<ApiRequestError>);
    expect(mockDb.load()).toEqual(snap1);

    const snap2 = mockDb.load();
    await expect(
      transitionTicket(http, assignTicketItem!.id, { to: 'SOLVED' }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      details: { status: 'ASSIGN' },
    } satisfies Partial<ApiRequestError>);
    expect(mockDb.load()).toEqual(snap2);

    // KTV cannot edit processing fields when ticket is in APPROVAL
    const snap3 = mockDb.load();
    await expect(
      updateTicket(http, DEMO_TICKETS.A_APPROVAL_1, {
        problem_description: 'Sửa thử',
        service_details: 'Sửa thử',
        fault_cause: 'THF',
        solution_status: 'SWUP',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
    } satisfies Partial<ApiRequestError>);
    expect(mockDb.load()).toEqual(snap3);

    // COORD calling assign on REJECTED -> 409 per B10 even though ticket-rules allows it
    await signInAs('dieuphoi.mb');
    const snap4 = mockDb.load();
    await expect(
      assignTicket(http, DEMO_TICKETS.REJECTED_1, { engineer_id: 3 }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
    } satisfies Partial<ApiRequestError>);
    expect(mockDb.load()).toEqual(snap4);

    // Error ordering (W5/W6): Origin checked BEFORE path ID; edit permission checked BEFORE Idempotency-Key & body
    const coordCsrf = mockDb.load().session!.csrf_token;
    const snap5 = mockDb.load();
    const badOriginBadIdRes = await fetch('http://localhost/api/v1/tickets/0/assign', {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example.com',
        'Content-Type': 'application/json',
        'X-CSRF-Token': coordCsrf,
      },
      body: JSON.stringify({ engineer_id: 3 }),
    });
    expect(badOriginBadIdRes.status).toBe(403);
    await expect(badOriginBadIdRes.json()).resolves.toMatchObject({ code: 'CSRF_INVALID' });
    expect(mockDb.load()).toEqual(snap5);

    const coordAddPartNoKeyRes = await fetch(
      `http://localhost/api/v1/tickets/${DEMO_TICKETS.A_APPROVAL_1}/parts`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': coordCsrf,
        },
        body: JSON.stringify({}),
      },
    );
    expect(coordAddPartNoKeyRes.status).toBe(403);
    await expect(coordAddPartNoKeyRes.json()).resolves.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockDb.load()).toEqual(snap5);

    const coordAddFileNoKeyRes = await fetch(
      `http://localhost/api/v1/tickets/${DEMO_TICKETS.A_APPROVAL_1}/files`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': coordCsrf,
        },
        body: JSON.stringify({}),
      },
    );
    expect(coordAddFileNoKeyRes.status).toBe(403);
    await expect(coordAddFileNoKeyRes.json()).resolves.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockDb.load()).toEqual(snap5);

    const coordSignNoKeyRes = await fetch(
      `http://localhost/api/v1/tickets/${DEMO_TICKETS.A_APPROVAL_1}/signs`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': coordCsrf,
        },
        body: JSON.stringify({}),
      },
    );
    expect(coordSignNoKeyRes.status).toBe(403);
    await expect(coordSignNoKeyRes.json()).resolves.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockDb.load()).toEqual(snap5);

    const coordUpdateInvalidBodyRes = await fetch(
      `http://localhost/api/v1/tickets/${DEMO_TICKETS.A_APPROVAL_1}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': coordCsrf,
        },
        body: JSON.stringify({ bad: true }),
      },
    );
    expect(coordUpdateInvalidBodyRes.status).toBe(403);
    await expect(coordUpdateInvalidBodyRes.json()).resolves.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockDb.load()).toEqual(snap5);

    const badOriginApproveRes = await fetch('http://localhost/api/v1/tickets/0/approve', {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example.com',
        'Content-Type': 'application/json',
        'X-CSRF-Token': coordCsrf,
      },
      body: JSON.stringify({ satisfaction: 1 }),
    });
    expect(badOriginApproveRes.status).toBe(403);
    await expect(badOriginApproveRes.json()).resolves.toMatchObject({ code: 'CSRF_INVALID' });
    expect(mockDb.load()).toEqual(snap5);
  });

  it.each(['parts', 'files', 'signs'])(
    'returns the status conflict before a missing key or invalid body for %s',
    async (endpoint) => {
      await signInAs('ktv.mb1');
      const before = mockDb.load();
      const path = `/tickets/${DEMO_TICKETS.A_APPROVAL_1}/${endpoint}`;
      for (const idempotencyKey of [undefined, 'unused-key']) {
        await expect(
          http.request('POST', path, { body: {}, idempotencyKey }),
        ).rejects.toMatchObject({
          status: 409,
          code: 'CONFLICT',
          details: { reason: 'NOT_ALLOWED_FROM_STATUS', status: 'APPROVAL' },
        });
        expect(mockDb.load()).toEqual(before);
      }
    },
  );

  it.each([
    ['ktv.mb1', 'PUT', '', DEMO_TICKETS.A_APPROVAL_1, 'APPROVAL'],
    ['dieuphoi.mb', 'POST', '/assign', DEMO_TICKETS.REJECTED_1, 'REJECTED'],
    ['dieuphoi.mb', 'PUT', '/review-comment', DEMO_TICKETS.NEW_FROM_EMAIL, 'NEW'],
    ['dieuphoi.mb', 'POST', '/approve', DEMO_TICKETS.NEW_FROM_EMAIL, 'NEW'],
    ['dieuphoi.mb', 'POST', '/reject', DEMO_TICKETS.NEW_FROM_EMAIL, 'NEW'],
  ] as const)(
    'returns the status conflict before an invalid body for %s %s /tickets/:id%s',
    async (username, method, endpoint, id, status) => {
      await signInAs(username);
      const before = mockDb.load();
      await expect(
        http.request(method, `/tickets/${id}${endpoint}`, { body: { bad: true } }),
      ).rejects.toMatchObject({
        status: 409,
        code: 'CONFLICT',
        details: { reason: 'NOT_ALLOWED_FROM_STATUS', status },
      });
      expect(mockDb.load()).toEqual(before);
    },
  );

  it('replays matching writes after submission without allowing new writes', async () => {
    await signInAs('ktv.mb2');
    const id = DEMO_TICKETS.REJECTED_1;
    const part = {
      kind: 'REPLACE',
      sparepart_code: 'SP-01',
      description: 'Cảm biến',
      qty: 1,
    } as const;
    const photo = { kind: 'PHOTO', sample: 'anh-4' } as const;
    const sign = { stage: 'SOLVED', signer_type: 'ENG', path_d: VALID_PATH } as const;
    await addPart(http, id, part, 'retry-part');
    await addPhoto(http, id, photo, 'retry-photo');
    await signField(http, id, sign, 'retry-sign');
    await transitionTicket(http, id, { to: 'SOLVED' });
    await transitionTicket(http, id, { to: 'APPROVAL' });

    const before = mockDb.load();
    expect((await addPart(http, id, part, 'retry-part')).status).toBe('APPROVAL');
    expect((await addPhoto(http, id, photo, 'retry-photo')).status).toBe('APPROVAL');
    expect((await signField(http, id, sign, 'retry-sign')).status).toBe('APPROVAL');
    await expect(
      http.request('POST', `/tickets/${id}/parts`, { body: {}, idempotencyKey: 'retry-part' }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      details: { reason: 'NOT_ALLOWED_FROM_STATUS', status: 'APPROVAL' },
    });
    await expect(addPart(http, id, part, 'new-part')).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      details: { reason: 'NOT_ALLOWED_FROM_STATUS', status: 'APPROVAL' },
    });
    expect(mockDb.load()).toEqual(before);
  });

  it('rechecks status if a ticket leaves APPROVAL while the review body is read', async () => {
    await signInAs('dieuphoi.mb');
    const id = DEMO_TICKETS.B_APPROVAL;
    const changed = mockDb.load();
    changed.tickets.find((ticket) => ticket.id === id)!.status = 'SUCCESS';
    const jsonSpy = vi.spyOn(Request.prototype, 'json').mockImplementationOnce(async function (
      this: Request,
    ) {
      const body: unknown = JSON.parse(await this.text());
      mockDb.save(changed);
      return body;
    });
    try {
      await expect(
        saveReviewComment(http, id, { review_comment: 'Ghi chú' }),
      ).rejects.toMatchObject({
        status: 409,
        code: 'CONFLICT',
        details: { reason: 'NOT_ALLOWED_FROM_STATUS', status: 'SUCCESS' },
      });
      expect(mockDb.load()).toEqual(changed);
    } finally {
      jsonSpy.mockRestore();
    }
  });

  it('validates manual creation, idempotency, midnight VN rollover, and blocks unmasked contact data', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_TIME);

    await signInAs('dieuphoi.mb');

    // Missing contact_name -> 400
    await expect(
      createTicket(
        http,
        {
          equipment_id: DEMO_EQUIPMENT.A_VTM,
          contact_name: '   ',
          ticket_type: TICKET_TYPE.CORRECTIVE,
          fault_description: 'Lỗi khay tiền',
          tower: 'LEFT',
          source: 'MANUAL',
        },
        'idem-err-1',
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });

    // VTM CM missing tower -> 400
    await expect(
      createTicket(
        http,
        {
          equipment_id: DEMO_EQUIPMENT.A_VTM,
          contact_name: 'Liên hệ A',
          ticket_type: TICKET_TYPE.CORRECTIVE,
          fault_description: 'Lỗi đầu đọc thẻ',
          source: 'MANUAL',
        },
        'idem-err-2',
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });

    // Unmasked 10-digit phone or non-example.com email in description -> 400, not persisted
    const beforeCount = (await listTickets(http)).total;
    const rawDigits = ['091', '234', '5678'].join('');
    await expect(
      createTicket(
        http,
        {
          equipment_id: DEMO_EQUIPMENT.A_VTM,
          contact_name: 'Liên hệ A',
          ticket_type: TICKET_TYPE.PREVENTIVE,
          fault_description: `Gọi số ${rawDigits} khi tới`,
          source: 'MANUAL',
        },
        'idem-err-3',
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });

    const foreignEmail = ['user', 'bank-test.vn'].join('@');
    await expect(
      createTicket(
        http,
        {
          equipment_id: DEMO_EQUIPMENT.A_VTM,
          contact_name: 'Liên hệ A',
          ticket_type: TICKET_TYPE.PREVENTIVE,
          fault_description: `Liên hệ ${foreignEmail}`,
          source: 'MANUAL',
        },
        'idem-err-4',
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });

    expect((await listTickets(http)).total).toBe(beforeCount);

    // PHONE create twice with same idempotency key -> same ticket, 1 step
    const phoneInput = {
      equipment_id: DEMO_EQUIPMENT.A_VTM,
      contact_name: 'Cán bộ trực chi nhánh',
      contact_phone: '09xx xxx 301',
      ticket_type: TICKET_TYPE.PREVENTIVE,
      fault_description: 'Bảo trì định kỳ theo yêu cầu chi nhánh',
      source: 'PHONE' as const,
    };
    const first = await createTicket(http, phoneInput, 'idem-phone-1');
    const second = await createTicket(http, phoneInput, 'idem-phone-1');
    expect(second.id).toBe(first.id);
    expect(second.steps).toHaveLength(1);
    expect((await listTickets(http)).total).toBe(beforeCount + 1);

    // Same idempotency key with different body -> 409
    await expect(
      createTicket(http, { ...phoneInput, fault_description: 'Nội dung khác' }, 'idem-phone-1'),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });

    // Roll clock past 00:00 15/12 +07:00 -> T202612150001
    vi.setSystemTime(new Date('2026-12-15T00:05:00+07:00'));
    const nextDay = await createTicket(http, phoneInput, 'idem-next-day-1');
    expect(nextDay.ticket_no).toBe('T202612150001');
  });

  it('computes deadline and overtime accurately for CM, PM, SLM appointment, receiving_time, and APPROVAL', () => {
    const baseTicket = {
      ticket_type: TICKET_TYPE.CORRECTIVE,
      status: 'SOLVING' as const,
      commit_tat_hours: 4,
      receiving_time: '2026-12-14T08:00:00+07:00',
      slm_appointment_time: '2026-12-14T09:00:00+07:00',
    };

    const atExactDue = getDeadline(baseTicket, new Date('2026-12-14T13:00:00+07:00'));
    expect(atExactDue.due_at).toBe('2026-12-14T13:00:00+07:00');
    expect(atExactDue.is_overtime).toBe(false);

    const oneSecPast = getDeadline(baseTicket, new Date('2026-12-14T13:00:01+07:00'));
    expect(oneSecPast.is_overtime).toBe(true);

    const noAppt = getDeadline(
      { ...baseTicket, slm_appointment_time: null },
      new Date('2026-12-14T12:00:01+07:00'),
    );
    expect(noAppt.due_at).toBe('2026-12-14T12:00:00+07:00');
    expect(noAppt.is_overtime).toBe(true);

    const neitherTime = getDeadline(
      { ...baseTicket, slm_appointment_time: null, receiving_time: null },
      new Date('2026-12-14T18:00:00+07:00'),
    );
    expect(neitherTime.due_at).toBeNull();
    expect(neitherTime.is_overtime).toBe(false);

    const pmTicket = getDeadline(
      { ...baseTicket, ticket_type: TICKET_TYPE.PREVENTIVE },
      new Date('2026-12-14T18:00:00+07:00'),
    );
    expect(pmTicket.due_at).toBeNull();
    expect(pmTicket.is_overtime).toBe(false);

    const approvalPastDue = getDeadline(
      { ...baseTicket, status: 'APPROVAL' },
      new Date('2026-12-14T18:00:00+07:00'),
    );
    expect(approvalPastDue.due_at).toBe('2026-12-14T13:00:00+07:00');
    expect(approvalPastDue.is_overtime).toBe(false);
  });

  it('adds and deletes parts and photos with logs and duplicate photo protection', async () => {
    await signInAs('ktv.mb1');
    const my = await listMyTickets(http);
    const solvingTicket = my.items.find((t) => t.status === 'SOLVING');
    expect(solvingTicket).toBeDefined();

    const beforeDetail = await getTicket(http, solvingTicket!.id);
    const initialLogCount = beforeDetail.log.length;

    const withPart = await addPart(
      http,
      solvingTicket!.id,
      {
        kind: 'REPLACE',
        sparepart_code: 'SP-ROLL-01',
        description: 'Con lăn kéo tiền',
        qty: 1,
        module_level: 'Level 1',
      },
      'idem-part-1',
    );
    const addedPart = withPart.parts[withPart.parts.length - 1]!;
    expect(withPart.log.length).toBe(initialLogCount + 1);

    const afterDeletePart = await deletePart(http, solvingTicket!.id, addedPart.id);
    expect(afterDeletePart.parts.some((p) => p.id === addedPart.id)).toBe(false);
    expect(afterDeletePart.log.length).toBe(initialLogCount + 2);

    const withPhoto1 = await addPhoto(
      http,
      solvingTicket!.id,
      { kind: 'PHOTO', sample: 'anh-1' },
      'idem-photo-1',
    );
    const withPhoto2 = await addPhoto(
      http,
      solvingTicket!.id,
      { kind: 'PHOTO', sample: 'anh-2' },
      'idem-photo-2',
    );
    const sampleFiles = withPhoto2.files.filter(
      (f) => f.sample === 'anh-1' || f.sample === 'anh-2',
    );
    expect(sampleFiles).toHaveLength(2);
    expect(sampleFiles.map((f) => f.url).sort()).toEqual(['/mau/anh-1.webp', '/mau/anh-2.webp']);

    await expect(
      addPhoto(http, solvingTicket!.id, { kind: 'PHOTO', sample: 'anh-1' }, 'idem-photo-dup'),
    ).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      details: { field: 'sample' },
    });

    const photo1 = withPhoto1.files.find((f) => f.sample === 'anh-1')!;
    const afterDeletePhoto = await deletePhoto(http, solvingTicket!.id, photo1.id);
    expect(afterDeletePhoto.files.some((f) => f.sample === 'anh-1')).toBe(false);
    expect(afterDeletePhoto.files.some((f) => f.sample === 'anh-2')).toBe(true);
  });

  it('filters tickets, orders /me/tickets per W-Q4, validates page_size, and paginates SOLVED', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_TIME);

    await signInAs('dieuphoi.mb');
    const onTime = await listTickets(http, {
      overtime: false,
      status: [
        'NEW',
        'ASSIGN',
        'RECEIVING',
        'STARTOFF',
        'ARRIVED',
        'SOLVING',
        'SOLVED',
        'REJECTED',
      ],
    });
    expect(onTime.items.length).toBeGreaterThan(0);
    expect(onTime.items.every((t) => !t.is_overtime)).toBe(true);

    const vtmCm = await listTickets(http, {
      equipment_id: DEMO_EQUIPMENT.A_VTM,
      ticket_type: TICKET_TYPE.CORRECTIVE,
    });
    expect(vtmCm.items.length).toBeGreaterThan(0);
    expect(
      vtmCm.items.every(
        (t) => t.equipment_id === DEMO_EQUIPMENT.A_VTM && t.ticket_type === TICKET_TYPE.CORRECTIVE,
      ),
    ).toBe(true);

    await expect(listTickets(http, { page_size: 201 })).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_FAILED',
    });

    const solvedPage2 = await listTickets(http, { status: ['SOLVED'], page: 2, page_size: 5 });
    expect(solvedPage2.total).toBeGreaterThanOrEqual(6);
    expect(solvedPage2.items.length).toBeGreaterThanOrEqual(1);

    // W-Q4 ordering on /me/tickets with explicit non-empty assertions and ID pair checks
    await signInAs('ktv.mb1');
    const mb1 = await listMyTickets(http);
    expect(mb1.items.length).toBeGreaterThanOrEqual(2);
    const mb1WithAppt = mb1.items.filter((t) => t.slm_appointment_time !== null);
    expect(mb1WithAppt.length).toBeGreaterThanOrEqual(2);
    expect(mb1WithAppt.map((t) => t.id)).toEqual([7, 8]);
    const mb1Keys = mb1.items.map((t) => t.slm_appointment_time ?? t.call_in_time);
    expect(mb1Keys).toEqual([...mb1Keys].sort());

    await signInAs('ktv.mb2');
    const mb2 = await listMyTickets(http);
    const mb2NoAppt = mb2.items.filter((t) => t.slm_appointment_time === null);
    expect(mb2NoAppt.length).toBeGreaterThanOrEqual(2);
    const mb2CallIns = mb2NoAppt.map((t) => t.call_in_time);
    expect(mb2CallIns).toEqual([...mb2CallIns].sort());
    expect(mb2NoAppt.map((t) => t.id)).toEqual([15, DEMO_TICKETS.REJECTED_1, 9, 10]);
  });

  it('rejects malformed query filters (non-ISO dates and empty status), Unicode non-example emails, leaves db untouched on blocked writes, keeps manual fault_level=null and allows qty=10001', async () => {
    await signInAs('dieuphoi.mb');

    // Non-ISO call_in_from and empty status= must fail with 400
    await expect(listTickets(http, { call_in_from: '1' })).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_FAILED',
    });
    await expect(listTicketReports(http, { call_in_from: '1' })).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_FAILED',
    });
    const emptyStatusRes = await fetch('http://localhost/api/v1/tickets?status=');
    expect(emptyStatusRes.status).toBe(400);
    await expect(emptyStatusRes.json()).resolves.toMatchObject({ code: 'VALIDATION_FAILED' });

    // Unicode local-part email and comma-separated email list outside example.com must fail with 400 and leave db untouched
    const snapBeforeUnicode = mockDb.load();
    const unicodeEmail = ['thư', 'example.org'].join('@');
    await expect(
      saveReviewComment(http, DEMO_TICKETS.A_APPROVAL_1, {
        review_comment: `Liên hệ ${unicodeEmail} khi kiểm tra`,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
    expect(mockDb.load()).toEqual(snapBeforeUnicode);

    const commaEmailList = ['a@example.com', ['b', 'example.org'].join('@')].join(',');
    await expect(
      saveReviewComment(http, DEMO_TICKETS.A_APPROVAL_1, {
        review_comment: commaEmailList,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
    expect(mockDb.load()).toEqual(snapBeforeUnicode);

    // Blocked write (APPROVE on BOTH) must leave exact db snapshot untouched
    const snapBeforeBlocked = mockDb.load();
    await expect(
      approveTicket(http, DEMO_TICKETS.A_APPROVAL_1, { satisfaction: 2 }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    expect(mockDb.load()).toEqual(snapBeforeBlocked);

    // Manual CM ticket leaves fault_level = null (does not invent Normal=3)
    const manualCm = await createTicket(
      http,
      {
        equipment_id: DEMO_EQUIPMENT.A_VTM,
        contact_name: 'Liên hệ kiểm thử',
        ticket_type: TICKET_TYPE.CORRECTIVE,
        fault_description: 'Kiểm tra mức lỗi mặc định null',
        tower: 'LEFT',
        source: 'MANUAL',
      },
      'idem-manual-fault-level',
    );
    expect(manualCm.fault_level).toBeNull();

    // Assign logs status, engineer_id, assigned_at
    const assigned = await assignTicket(http, manualCm.id, { engineer_id: 3 });
    expect(assigned.log.map((l) => l.field)).toEqual(
      expect.arrayContaining(['status', 'engineer_id', 'assigned_at']),
    );

    // qty = 10001 allowed; deleting highest-ID part/photo never reuses ID
    await signInAs('ktv.mb1');
    const my = await listMyTickets(http);
    const solving = my.items.find((t) => t.status === 'SOLVING')!;

    const withLargePart = await addPart(
      http,
      solving.id,
      {
        kind: 'REPLACE',
        sparepart_code: 'SP-BULK-01',
        description: 'Vật tư tiêu hao số lượng lớn',
        qty: 10001,
      },
      'idem-large-qty',
    );
    const largePart = withLargePart.parts[withLargePart.parts.length - 1]!;
    expect(largePart.qty).toBe(10001);

    await deletePart(http, solving.id, largePart.id);
    const withSecondPart = await addPart(
      http,
      solving.id,
      {
        kind: 'REPLACE',
        sparepart_code: 'SP-BULK-02',
        description: 'Vật tư mới sau khi xóa',
        qty: 1,
      },
      'idem-part-after-delete',
    );
    const secondPart = withSecondPart.parts[withSecondPart.parts.length - 1]!;
    expect(secondPart.id).toBeGreaterThan(largePart.id);
    await expect(deletePart(http, solving.id, largePart.id)).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect((await getTicket(http, solving.id)).parts.some((p) => p.id === secondPart.id)).toBe(
      true,
    );

    // Same monotonic ID check for photos
    const withPhotoA = await addPhoto(
      http,
      solving.id,
      { kind: 'PHOTO', sample: 'anh-3' },
      'idem-photo-mono-1',
    );
    const photoA = withPhotoA.files.find((f) => f.sample === 'anh-3')!;
    await deletePhoto(http, solving.id, photoA.id);
    const withPhotoB = await addPhoto(
      http,
      solving.id,
      { kind: 'PHOTO', sample: 'anh-4' },
      'idem-photo-mono-2',
    );
    const photoB = withPhotoB.files.find((f) => f.sample === 'anh-4')!;
    expect(photoB.id).toBeGreaterThan(photoA.id);
    await expect(deletePhoto(http, solving.id, photoA.id)).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect((await getTicket(http, solving.id)).files.some((f) => f.id === photoB.id)).toBe(true);
  });

  it('does not overwrite newer session or concurrent bank signature when an in-flight COORD write resumes after await', async () => {
    await signInAs('dieuphoi.mb');
    const coordCsrf = mockDb.load().session!.csrf_token;

    const targetUrl = `http://localhost/api/v1/tickets/${DEMO_TICKETS.A_APPROVAL_1}/review-comment`;
    const bodyReadStarted = Promise.withResolvers<string>();
    const releaseBody = Promise.withResolvers<void>();

    const jsonSpy = vi.spyOn(Request.prototype, 'json').mockImplementationOnce(async function (
      this: Request,
    ) {
      bodyReadStarted.resolve(this.url);
      await releaseBody.promise;
      return JSON.parse(await this.text()) as unknown;
    });

    const staleWritePromise = fetch(targetUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': coordCsrf,
      },
      body: JSON.stringify({ review_comment: 'Nhận xét đến trễ không được ghi đè' }),
    });

    try {
      expect(await bodyReadStarted.promise).toBe(targetUrl);
      jsonSpy.mockRestore();

      // While COORD's write is paused awaiting body, switch to bank signer and sign A_APPROVAL_1
      await signInAs('nganhang.a');
      const signed = await signBank(
        http,
        DEMO_TICKETS.A_APPROVAL_1,
        {
          stage: 'APPROVAL',
          signer_type: 'CUSTOMER',
          signer_name: 'Đại diện Ngân hàng A',
          signer_position: 'Quản lý',
          signer_phone: '09xx xxx 105',
          path_d: VALID_PATH,
          satisfaction: 2,
          customer_review_comment: 'Ký đồng thời',
        },
        'idem-race-bank-sign',
      );
      expect(signed.status).toBe('SUCCESS');
    } finally {
      releaseBody.resolve();
    }

    const staleRes = await staleWritePromise;
    expect(staleRes.status).toBe(403);
    await expect(staleRes.json()).resolves.toMatchObject({ code: 'CSRF_INVALID' });

    const finalDb = mockDb.load();
    // Session must remain nganhang.a (id 5), NOT restored to dieuphoi.mb (id 2)
    expect(finalDb.session?.user_id).toBe(5);
    const a1 = finalDb.tickets.find((t) => t.id === DEMO_TICKETS.A_APPROVAL_1)!;
    expect(a1.status).toBe('SUCCESS');
    expect(a1.signs.some((s) => s.stage === 'APPROVAL')).toBe(true);
    expect(a1.review_comment).not.toBe('Nhận xét đến trễ không được ghi đè');
  });

  it('creates ticket and simulates email safely when equipment has nullable branch, model, and SLA commitment', async () => {
    const db = mockDb.load();
    const seededAt = db.customers[0]!.created_at;
    db.slaLevels.push({
      id: 50,
      name: 'Service Level Empty',
      active: true,
      commitments: { without_part: null, with_part: null },
      created_at: seededAt,
      updated_at: seededAt,
    });
    db.equipment.push({
      id: 501,
      serial_no: 'ATM-NULL-01',
      terminal_no: null,
      equipment_type: 'ATM',
      equipment_line: null,
      model: null,
      manufacturer: null,
      distributor: null,
      customer_id: 1,
      customer: { id: 1, name: 'Ngân hàng A' },
      branch_id: null,
      branch: null,
      station_id: 1,
      station: { id: 1, name: 'Trạm Miền Bắc' },
      equipment_status: null,
      service_status: null,
      sla_level_id: 50,
      sla_level: { id: 50, name: 'Service Level Empty' },
      contract_no: null,
      install_date: null,
      service_date: null,
      relocation_date: null,
      manufacture_date: null,
      ship_date: null,
      warranty_start: null,
      warranty_end: null,
      software_version: null,
      firmware_version: null,
      os: null,
      os_version: null,
      note: null,
      has_bios_password: false,
      module_count: 0,
      version: 1,
      created_at: seededAt,
      updated_at: seededAt,
    });
    mockDb.save(db);

    await signInAs('dieuphoi.mb');
    const created = await createTicket(
      http,
      {
        equipment_id: 501,
        contact_name: 'Cán bộ chi nhánh mẫu',
        contact_phone: '09xx xxx 121',
        ticket_type: TICKET_TYPE.CORRECTIVE,
        fault_description: 'Thiết bị chưa gắn chi nhánh và mức SLA trống',
        tower: null,
        source: 'MANUAL',
      },
      'idem-null-eq-1',
    );

    expect(created.customer_name).toBe('Ngân hàng A');
    expect(created.branch_id).toBeNull();
    expect(created.branch_name).toBe('');
    expect(created.branch_address).toBe('');
    expect(created.due_at).toBeNull();
    const storedManualNull = mockDb.load().tickets.find((t) => t.id === created.id);
    expect(storedManualNull?.commit_tat_hours).toBeNull();

    // Control case: default A_VTM (seeded SLA Level A = 4h, branch NHA-MB-01) saves commit_tat_hours = 4
    const createdDefault = await createTicket(
      http,
      {
        equipment_id: DEMO_EQUIPMENT.A_VTM,
        contact_name: 'Cán bộ chi nhánh mẫu',
        contact_phone: '09xx xxx 122',
        ticket_type: TICKET_TYPE.CORRECTIVE,
        fault_description: 'Đối chứng mức SLA gốc 4 giờ',
        tower: 'LEFT',
        source: 'MANUAL',
      },
      'idem-default-vtm-1',
    );
    const storedDefaultManual = mockDb.load().tickets.find((t) => t.id === createdDefault.id);
    expect(storedDefaultManual?.commit_tat_hours).toBe(4);

    // simulateEmail always targets DEMO_EQUIPMENT.A_VTM (mock-only.ts):
    // 1) Default A_VTM (seeded SLA Level A -> 4h)
    const simDefault = await simulateEmail(http);
    const simDefaultTicket = await getTicket(http, simDefault.ticket_id);
    expect(simDefaultTicket.equipment_id).toBe(DEMO_EQUIPMENT.A_VTM);
    expect(simDefaultTicket.customer_name).toBe('Ngân hàng A');
    expect(simDefaultTicket.branch_name).toBe('Chi nhánh NHA-MB-01');
    expect(simDefaultTicket.branch_address).toBe('Số 13 Đường Mẫu Bắc 03, Quận Cầu Giấy, Hà Nội');
    const storedSimDefault = mockDb.load().tickets.find((t) => t.id === simDefault.ticket_id);
    expect(storedSimDefault?.commit_tat_hours).toBe(4);

    // 2) Contrasting seeded SLA Level B (id=2 -> 6h) on A_VTM
    const dbLevelB = mockDb.load();
    const vtmLevelB = dbLevelB.equipment.find((e) => e.id === DEMO_EQUIPMENT.A_VTM);
    if (!vtmLevelB) throw new Error('Expected DEMO_EQUIPMENT.A_VTM in mockDb');
    vtmLevelB.sla_level_id = 2;
    vtmLevelB.sla_level = { id: 2, name: 'Service Level B' };
    mockDb.save(dbLevelB);

    const simLevelB = await simulateEmail(http);
    const storedSimLevelB = mockDb.load().tickets.find((t) => t.id === simLevelB.ticket_id);
    expect(storedSimLevelB?.commit_tat_hours).toBe(6);

    // 3) Missing without_part commitment (SLA id=50) & null branch on A_VTM -> commit_tat_hours = null
    const dbMissing = mockDb.load();
    const vtmEq = dbMissing.equipment.find((e) => e.id === DEMO_EQUIPMENT.A_VTM);
    if (!vtmEq) throw new Error('Expected DEMO_EQUIPMENT.A_VTM in mockDb');
    vtmEq.branch_id = null;
    vtmEq.branch = null;
    vtmEq.sla_level_id = 50;
    vtmEq.sla_level = { id: 50, name: 'Service Level Empty' };
    mockDb.save(dbMissing);

    const simMissing = await simulateEmail(http);
    const simMissingTicket = await getTicket(http, simMissing.ticket_id);
    expect(simMissingTicket.customer_name).toBe('Ngân hàng A');
    expect(simMissingTicket.branch_id).toBeNull();
    expect(simMissingTicket.branch_name).toBe('');
    expect(simMissingTicket.branch_address).toBe('');
    const storedSimMissing = mockDb.load().tickets.find((t) => t.id === simMissing.ticket_id);
    expect(storedSimMissing?.commit_tat_hours).toBeNull();

    // 4) Null sla_level_id on A_VTM -> commit_tat_hours = null
    const dbNoSla = mockDb.load();
    const vtmNoSla = dbNoSla.equipment.find((e) => e.id === DEMO_EQUIPMENT.A_VTM);
    if (!vtmNoSla) throw new Error('Expected DEMO_EQUIPMENT.A_VTM in mockDb');
    vtmNoSla.sla_level_id = null;
    vtmNoSla.sla_level = null;
    mockDb.save(dbNoSla);

    const simNoSla = await simulateEmail(http);
    const storedSimNoSla = mockDb.load().tickets.find((t) => t.id === simNoSla.ticket_id);
    expect(storedSimNoSla?.commit_tat_hours).toBeNull();
  });
});
