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
  listTickets,
  login,
  saveReviewComment,
  signBank,
  signField,
  transitionTicket,
  updateTicket,
} from '@vpm/api-client';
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
      details: { missing: ['FIELD_ENG', 'FIELD_CUSTOMER'] },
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

  it('enforces endpoint permissions, transition conflicts, and B10 REJECTED->ASSIGN block', async () => {
    await signInAs('ktv.mb1');
    const my = await listMyTickets(http);
    const assignTicketItem = my.items.find((t) => t.status === 'ASSIGN');
    expect(assignTicketItem).toBeDefined();

    await expect(
      assignTicket(http, assignTicketItem!.id, { engineer_id: 3 }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    } satisfies Partial<ApiRequestError>);

    await expect(
      transitionTicket(http, assignTicketItem!.id, { to: 'SOLVED' }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      details: { status: 'ASSIGN' },
    } satisfies Partial<ApiRequestError>);

    // KTV cannot edit processing fields when ticket is in APPROVAL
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

    // COORD calling assign on REJECTED -> 409 per B10 even though ticket-rules allows it
    await signInAs('dieuphoi.mb');
    await expect(
      assignTicket(http, DEMO_TICKETS.REJECTED_1, { engineer_id: 3 }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
    } satisfies Partial<ApiRequestError>);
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

    // W-Q4 ordering on /me/tickets
    await signInAs('ktv.mb1');
    const mb1 = await listMyTickets(http);
    const mb1Keys = mb1.items.map((t) => t.slm_appointment_time ?? t.call_in_time);
    expect(mb1Keys).toEqual([...mb1Keys].sort());

    await signInAs('ktv.mb2');
    const mb2 = await listMyTickets(http);
    const mb2NoAppt = mb2.items.filter((t) => t.slm_appointment_time === null);
    expect(mb2NoAppt.length).toBeGreaterThanOrEqual(2);
    const mb2CallIns = mb2NoAppt.map((t) => t.call_in_time);
    expect(mb2CallIns).toEqual([...mb2CallIns].sort());

    // Ensure failed writes did not corrupt db
    expect(mockDb.load().tickets.length).toBe(45);
  });
});
