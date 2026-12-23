import {
  ApiRequestError,
  assignTicket,
  createHttp,
  getBankTicket,
  getTicket,
  listBankApprovals,
  listBankTickets,
  listCandidates,
  listCustomers,
  listTickets,
  listUsers,
  login,
  rejectBankTicket,
  signBank,
} from '@vpm/api-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_PASSWORD } from '../db/accounts';
import { DEMO_TICKETS } from '../db/seed';
import { mockDb } from '../db/store';
import { server } from '../node';

const http = createHttp({ baseUrl: 'http://localhost/api/v1' });
const VALID_PATH = 'M 10 10 L 120 40';

const BANK_LIST_KEYS = [
  'id',
  'ticket_no',
  'status',
  'branch_name',
  'terminal_no',
  'serial_no',
  'call_in_time',
].sort();

const BANK_VIEW_KEYS = [
  'id',
  'ticket_no',
  'status',
  'is_overtime',
  'signature_stage',
  'submission_no',
  'customer_name',
  'branch_name',
  'branch_address',
  'contact_name',
  'contact_phone',
  'equipment_type',
  'serial_no',
  'terminal_no',
  'tower',
  'warranty_end',
  'ticket_type',
  'fault_level',
  'fault_description',
  'call_in_time',
  'slm_appointment_time',
  'cit_appointment_time',
  'engineer_id',
  'engineer_name',
  'receiving_time',
  'setoff_time',
  'arrive_time',
  'start_time',
  'completion_time',
  'submitted_at',
  'approved_at',
  'problem_description',
  'service_details',
  'fault_cause',
  'solution_status',
  'parts',
  'files',
  'signs',
  'satisfaction',
  'customer_review_comment',
].sort();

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

describe('MSW scope enforcement and BankTicketView allowlist', () => {
  it('blocks out-of-scope ticket reads and operations with 404 before permission/state checks', async () => {
    const db = mockDb.load();
    const southTicket = db.tickets.find((t) => t.station_id === 3);
    expect(southTicket).toBeDefined();

    // COORD North reading South ticket -> 404
    await signInAs('dieuphoi.mb');
    await expect(getTicket(http, southTicket!.id)).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    } satisfies Partial<ApiRequestError>);

    // COORD total only counts North
    const northTotal = db.tickets.filter((t) => t.station_id === 1).length;
    const coordList = await listTickets(http);
    expect(coordList.total).toBe(northTotal);

    // COORD permissions on users vs candidates
    await expect(listUsers(http)).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    const candidates = await listCandidates(http, { station_id: 1 });
    expect(candidates.length).toBeGreaterThan(0);

    // ktv.mb1 reading ticket assigned to ktv.mb2 -> 404
    await signInAs('ktv.mb1');
    await expect(getTicket(http, DEMO_TICKETS.A_APPROVAL_2)).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });

    // ENG calling assign on unassigned NEW ticket -> 404 before role check
    await expect(
      assignTicket(http, DEMO_TICKETS.NEW_FROM_EMAIL, { engineer_id: 3 }),
    ).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });

    // KTV from another station cannot read North ticket
    const southEng = db.users.find((u) => u.roles.includes('ENG') && u.station_ids.includes(3))!;
    db.session = { user_id: southEng.id, csrf_token: 'south-eng-tok' };
    mockDb.save(db);
    http.setCsrfToken('south-eng-tok');
    await expect(getTicket(http, DEMO_TICKETS.A_APPROVAL_1)).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });

  it('enforces CUSTOMER_SIGNER scope by customer, branch, status, and signature_stage', async () => {
    await signInAs('nganhang.a');

    // Bank B ticket -> 404
    await expect(getBankTicket(http, DEMO_TICKETS.B_APPROVAL)).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });

    // Bank A ticket in SOLVING -> 404
    const db = mockDb.load();
    const solvingA = db.tickets.find((t) => t.customer_id === 1 && t.status === 'SOLVING');
    expect(solvingA).toBeDefined();
    await expect(getBankTicket(http, solvingA!.id)).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });

    // Switch Bank A config to BEFORE_SUBMIT -> reject on A_APPROVAL_1 returns 404
    const bankA = db.customers.find((c) => c.id === 1)!;
    bankA.signature_stage = 'BEFORE_SUBMIT';
    mockDb.save(db);
    await expect(
      rejectBankTicket(http, DEMO_TICKETS.A_APPROVAL_1, { comment: 'Không hợp lệ' }),
    ).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });

    // Internal signature_stage mutation never leaks into GET /customers for ADMIN or COORD
    await signInAs('admin');
    const adminCustomers = await listCustomers(http);
    expect(adminCustomers.items.every((c) => !Object.hasOwn(c, 'signature_stage'))).toBe(true);
    await signInAs('dieuphoi.mb');
    const coordCustomers = await listCustomers(http);
    expect(coordCustomers.items.every((c) => !Object.hasOwn(c, 'signature_stage'))).toBe(true);

    // Restore BOTH and test branch-restricted signer scoped to A_APPROVAL_2's branch
    const db2 = mockDb.load();
    db2.customers.find((c) => c.id === 1)!.signature_stage = 'BOTH';
    const a1 = db2.tickets.find((t) => t.id === DEMO_TICKETS.A_APPROVAL_1)!;
    const a2 = db2.tickets.find((t) => t.id === DEMO_TICKETS.A_APPROVAL_2)!;
    expect(a2.branch_id).not.toBeNull();
    expect(a2.branch_id).not.toBe(a1.branch_id);
    const restrictedSignerId = 999;
    db2.users.push({
      id: restrictedSignerId,
      username: 'nganhang.a.cn2',
      full_name: 'Người ký chi nhánh riêng',
      email: 'nganhang.a.cn2@example.com',
      phone: '09xx xxx 199',
      locale: 'vi',
      must_change_password: false,
      locked: false,
      all_stations: false,
      team_id: null,
      customer_id: 1,
      last_login_at: null,
      roles: ['CUSTOMER_SIGNER'],
      station_ids: [],
      version: 1,
      created_at: a1.call_in_time,
      updated_at: a1.call_in_time,
    });
    db2.userBranches[restrictedSignerId] = [a2.branch_id!];
    db2.session = { user_id: restrictedSignerId, csrf_token: 'branch-tok' };
    mockDb.save(db2);
    http.setCsrfToken('branch-tok');

    await expect(getBankTicket(http, DEMO_TICKETS.A_APPROVAL_1)).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
    const allowedA2 = await getBankTicket(http, DEMO_TICKETS.A_APPROVAL_2);
    expect(allowedA2.id).toBe(DEMO_TICKETS.A_APPROVAL_2);

    // Branch-restricted signer's lists must return ONLY [DEMO_TICKETS.A_APPROVAL_2]
    const restrictedApprovals = await listBankApprovals(http);
    const restrictedTickets = await listBankTickets(http);
    expect(restrictedApprovals.total).toBe(1);
    expect(restrictedApprovals.items.map((t) => t.id)).toEqual([DEMO_TICKETS.A_APPROVAL_2]);
    expect(restrictedTickets.total).toBe(1);
    expect(restrictedTickets.items.map((t) => t.id)).toEqual([DEMO_TICKETS.A_APPROVAL_2]);
  });

  it('returns exact allowed key sets, exact visible ID sets, and only active SOLVED signs for BankTicketView across all endpoints, then 404 after sign/reject', async () => {
    // Inject an invalidated SOLVED sign and an old APPROVAL sign onto A_APPROVAL_1 to verify BankTicketView strips them
    const seededDb = mockDb.load();
    const a1Seed = seededDb.tickets.find((t) => t.id === DEMO_TICKETS.A_APPROVAL_1)!;
    const expectedA1ActiveSignIds = a1Seed.signs
      .filter((s) => s.stage === 'SOLVED' && s.invalidated_at === null)
      .map((s) => s.id)
      .sort((a, b) => a - b);
    expect(expectedA1ActiveSignIds).toHaveLength(2);
    const a2Seed = seededDb.tickets.find((t) => t.id === DEMO_TICKETS.A_APPROVAL_2)!;
    const expectedA2ActiveSignIds = a2Seed.signs
      .filter((s) => s.stage === 'SOLVED' && s.invalidated_at === null)
      .map((s) => s.id)
      .sort((a, b) => a - b);
    expect(expectedA2ActiveSignIds).toHaveLength(2);
    a1Seed.signs.push(
      {
        id: 9001,
        stage: 'SOLVED',
        signer_type: 'ENG',
        submission_no: 0,
        signer_name: 'KTV cũ',
        signer_phone: '09xx xxx 103',
        signer_position: 'Kỹ thuật viên',
        path_d: VALID_PATH,
        signed_at: a1Seed.call_in_time,
        invalidated_at: a1Seed.call_in_time,
      },
      {
        id: 9002,
        stage: 'APPROVAL',
        signer_type: 'CUSTOMER',
        submission_no: 0,
        signer_name: 'Người ký cũ',
        signer_phone: '09xx xxx 105',
        signer_position: 'Quản lý',
        path_d: VALID_PATH,
        signed_at: a1Seed.call_in_time,
        invalidated_at: a1Seed.call_in_time,
      },
    );
    mockDb.save(seededDb);

    await signInAs('nganhang.a');

    const expectedBankAIds = seededDb.tickets
      .filter((t) => t.customer_id === 1 && t.status === 'APPROVAL')
      .map((t) => t.id)
      .sort((a, b) => a - b);

    const approvals = await listBankApprovals(http, { page_size: 100 });
    expect(approvals.total).toBe(expectedBankAIds.length);
    expect(approvals.items.map((t) => t.id).sort((a, b) => a - b)).toEqual(expectedBankAIds);
    for (const item of approvals.items) {
      expect(Object.keys(item).sort()).toEqual(BANK_LIST_KEYS);
    }

    const bankTickets = await listBankTickets(http, { page_size: 100 });
    expect(bankTickets.total).toBe(expectedBankAIds.length);
    expect(bankTickets.items.map((t) => t.id).sort((a, b) => a - b)).toEqual(expectedBankAIds);
    for (const item of bankTickets.items) {
      expect(Object.keys(item).sort()).toEqual(BANK_LIST_KEYS);
    }

    const detail = await getBankTicket(http, DEMO_TICKETS.A_APPROVAL_1);
    expect(Object.keys(detail).sort()).toEqual(BANK_VIEW_KEYS);
    expect(detail.signs.map((s) => s.id).sort((a, b) => a - b)).toEqual(expectedA1ActiveSignIds);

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
      },
      'idem-scope-sign',
    );
    expect(Object.keys(signed).sort()).toEqual(BANK_VIEW_KEYS);
    expect(signed.signs.map((s) => s.id).sort((a, b) => a - b)).toEqual(expectedA1ActiveSignIds);

    // After signing, GET /tickets/{id} returns 404 for CUSTOMER_SIGNER
    await expect(getBankTicket(http, DEMO_TICKETS.A_APPROVAL_1)).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });

    // Reject A_APPROVAL_2 -> exact BankTicketView keys and exact active SOLVED sign IDs, then 404 on re-read
    const rejected = await rejectBankTicket(http, DEMO_TICKETS.A_APPROVAL_2, {});
    expect(Object.keys(rejected).sort()).toEqual(BANK_VIEW_KEYS);
    expect(rejected.signs.map((s) => s.id).sort((a, b) => a - b)).toEqual(expectedA2ActiveSignIds);
    await expect(getBankTicket(http, DEMO_TICKETS.A_APPROVAL_2)).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });
});
