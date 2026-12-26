import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REVIEW_RULES,
  TPBANK_TMS_CONFIG,
  TPBANK_TMS_TEMPLATE,
  cellLines,
  checkRepeat,
  documentLines,
  extractTables,
  filterSource,
  incidentMailOf,
  matchesReviewRules,
  normalizePhone,
  ownQueueReason,
  parseAuthResults,
  parseContactLine,
  parseIntro,
  parseTableFields,
  parserConfigFrom,
  parseTower,
  primaryContact,
  processBatch,
  queueReasonOf,
  readEml,
  readHeaders,
  replayIncident,
  resolveFaultName,
  trialStateOf,
} from '../src/index.js';
import type { InputMail } from '../src/types.js';

const FIELD_COLUMNS = Object.values(TPBANK_TMS_TEMPLATE.fields).map((f) => f.column);

interface SyntheticMailOptions {
  file: string;
  date?: string | null;
  from?: string;
  subject?: string;
  dmarc?: 'pass' | 'fail';
  hasTable?: boolean;
  atmId?: string;
  atmName?: string;
  referenceNo?: string;
  startDate?: string;
  problem?: string;
  tower?: string;
  step?: string;
}

function buildSyntheticMail(opts: SyntheticMailOptions): InputMail {
  const from = opts.from ?? 'TMS Sender <support.vhml@tpb.com.vn>';
  const subject = opts.subject ?? 'TPBank KPSC VTM HN 00900001 synthetic test';
  const dmarc = opts.dmarc ?? 'pass';
  const hasTable = opts.hasTable ?? true;

  const tableValues: Record<string, string> = {
    'ATM ID': opts.atmId ?? '00900001',
    'ATM NAME': opts.atmName ?? 'VTM HN CHI NHANH 01',
    Address: 'So 1 Duong Mau 01, Phuong Mau, Ha Noi',
    Contact: 'Nguyen Van A01 - 0900000001 - contact01@example.com',
    'Reference number': opts.referenceNo ?? 'INC26120890000001',
    'Start Date': opts.startDate ?? '08-Dec-2026 08:00:00',
    Problem: opts.problem ?? 'Dispenser - Hardware error',
    Tower: opts.tower ?? 'Left',
    Step: opts.step ?? 'Assigned',
  };

  const headerCells = FIELD_COLUMNS.map((c) => `<td>&nbsp;${c}</td>`).join('');
  const valueCells = FIELD_COLUMNS.map((c) => `<td>&nbsp;${tableValues[c] ?? ''}</td>`).join('');
  const bodyHtml = hasTable
    ? `<html><body><p>Dear Anh\\Chị!</p><p>Máy đang lỗi Dispenser - Hardware error</p><table><tr>${headerCells}</tr><tr>${valueCells}</tr></table></body></html>`
    : '<html><body><p>Cảnh báo thiết bị không có bảng 9 cột</p></body></html>';

  const headerLines = [`From: ${from}`, 'To: alerts@example.com', `Subject: ${subject}`];
  if (opts.date !== null) {
    headerLines.push(`Date: ${opts.date ?? 'Tue, 08 Dec 2026 08:01:00 +0700'}`);
  }
  headerLines.push(
    `Authentication-Results: mx.example.com; spf=pass; dkim=pass; dmarc=${dmarc}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8',
    '',
    bodyHtml,
  );

  return {
    file: opts.file,
    raw: Buffer.from(headerLines.join('\r\n'), 'utf8'),
  };
}

describe('processBatch lifecycle, ordering, queueReason, and repeat 24h', () => {
  it('processes Close with earlier Date before Assigned of same INC -> [TMS_KHONG_KHOP, TAO_MOI] chronologically while returning input order', async () => {
    const assignedLater = buildSyntheticMail({
      file: '01-assigned-later.eml',
      date: 'Tue, 08 Dec 2026 09:00:00 +0700',
      referenceNo: 'INC26120890000010',
      step: 'Assigned',
    });
    const closeEarlier = buildSyntheticMail({
      file: '02-close-earlier.eml',
      date: 'Tue, 08 Dec 2026 08:00:00 +0700',
      referenceNo: 'INC26120890000010',
      step: 'Close',
    });

    const outcomes = await processBatch([assignedLater, closeEarlier], TPBANK_TMS_CONFIG);
    // Returned in input order
    expect(outcomes.map((o) => o.file)).toEqual(['01-assigned-later.eml', '02-close-earlier.eml']);
    expect(outcomes.map((o) => o.lifecycle)).toEqual(['TAO_MOI', 'TMS_KHONG_KHOP']);

    // Chronological order is [TMS_KHONG_KHOP, TAO_MOI]
    const chronological = [...outcomes].sort(
      (a, b) => (a.headerDate?.getTime() ?? 0) - (b.headerDate?.getTime() ?? 0),
    );
    expect(chronological.map((o) => o.lifecycle)).toEqual(['TMS_KHONG_KHOP', 'TAO_MOI']);
  });

  it('handles Assigned -> Close -> Assigned -> Assigned (identical assignments) as [TAO_MOI, DONG_TMS, CAP_NHAT_GUI_LAI, CAP_NHAT_GUI_LAI]', async () => {
    const inc = 'INC26120890000020';
    const mails: InputMail[] = [
      buildSyntheticMail({
        file: '01-assigned.eml',
        date: 'Tue, 08 Dec 2026 08:00:00 +0700',
        referenceNo: inc,
        problem: 'Card Reader - Error',
        tower: 'Left',
        step: 'Assigned',
      }),
      buildSyntheticMail({
        file: '02-close.eml',
        date: 'Tue, 08 Dec 2026 09:00:00 +0700',
        referenceNo: inc,
        // Even if Close carries different Problem/Tower text, later resends compare only with assignments
        problem: 'Close summary text',
        tower: 'Right',
        step: 'Close',
      }),
      buildSyntheticMail({
        file: '03-assigned-after-close.eml',
        date: 'Tue, 08 Dec 2026 10:00:00 +0700',
        referenceNo: inc,
        problem: 'Card Reader - Error',
        tower: 'Left',
        step: 'Assigned',
      }),
      buildSyntheticMail({
        file: '04-assigned-duplicate.eml',
        date: 'Tue, 08 Dec 2026 11:00:00 +0700',
        referenceNo: inc,
        problem: 'Card Reader - Error',
        tower: 'Left',
        step: 'Assigned',
      }),
    ];

    const outcomes = await processBatch(mails, TPBANK_TMS_CONFIG);
    expect(outcomes.map((o) => o.lifecycle)).toEqual([
      'TAO_MOI',
      'DONG_TMS',
      'CAP_NHAT_GUI_LAI',
      'CAP_NHAT_GUI_LAI',
    ]);
    expect(outcomes.map((o) => o.queueReason)).toEqual([null, null, null, null]);
  });

  it('keeps the Close time across Arrived and earlier resends', async () => {
    const inc = 'INC26120890000025';
    const mails: InputMail[] = [
      buildSyntheticMail({
        file: '01-assigned.eml',
        date: 'Tue, 08 Dec 2026 08:00:00 +0700',
        referenceNo: inc,
        problem: 'Card Reader - Error',
        tower: 'Left',
        step: 'Assigned',
      }),
      buildSyntheticMail({
        file: '02-close.eml',
        date: 'Tue, 08 Dec 2026 09:00:00 +0700',
        referenceNo: inc,
        step: 'Close',
      }),
      buildSyntheticMail({
        file: '03-arrived.eml',
        date: 'Tue, 08 Dec 2026 09:30:00 +0700',
        referenceNo: inc,
        step: 'Arrived',
      }),
      buildSyntheticMail({
        file: '04-assigned-after-close-and-arrived.eml',
        date: 'Tue, 08 Dec 2026 10:00:00 +0700',
        referenceNo: inc,
        problem: 'Card Reader - Error',
        tower: 'Left',
        step: 'In Progress',
      }),
      buildSyntheticMail({
        file: '05-assigned-duplicate.eml',
        date: 'Tue, 08 Dec 2026 10:30:00 +0700',
        referenceNo: inc,
        problem: 'Card Reader - Error',
        tower: 'Left',
        step: 'Assigned',
      }),
    ];

    const outcomes = await processBatch(mails, TPBANK_TMS_CONFIG);
    expect(outcomes.map((o) => o.lifecycle)).toEqual([
      'TAO_MOI',
      'DONG_TMS',
      'TMS_ARRIVED',
      'CAP_NHAT_GUI_LAI',
      'CAP_NHAT_GUI_LAI',
    ]);
  });

  it('gives THIEU_TRUONG_BAT_BUOC to an assignment without a valid Start Date and keeps it out of the repeat check', async () => {
    const mails: InputMail[] = [
      // Terminal 00900071: first INC has invalid Start Date (faultStartTime = null), second INC has valid Start Date
      buildSyntheticMail({
        file: '01-null-start.eml',
        date: 'Tue, 08 Dec 2026 08:00:00 +0700',
        atmId: '00900071',
        referenceNo: 'INC26120890000071',
        startDate: 'N/A',
        step: 'Assigned',
      }),
      buildSyntheticMail({
        file: '02-valid-start-after-null.eml',
        date: 'Tue, 08 Dec 2026 09:00:00 +0700',
        atmId: '00900071',
        referenceNo: 'INC26120890000072',
        startDate: '08-Dec-2026 09:00:00',
        step: 'Assigned',
      }),
      // Terminal 00900072: first INC has valid Start Date, second INC has null faultStartTime
      buildSyntheticMail({
        file: '03-valid-start-first.eml',
        date: 'Tue, 08 Dec 2026 10:00:00 +0700',
        atmId: '00900072',
        referenceNo: 'INC26120890000073',
        startDate: '08-Dec-2026 10:00:00',
        step: 'Assigned',
      }),
      buildSyntheticMail({
        file: '04-null-start-second.eml',
        date: 'Tue, 08 Dec 2026 11:00:00 +0700',
        atmId: '00900072',
        referenceNo: 'INC26120890000074',
        startDate: '31-Feb-2026 11:00:00',
        step: 'Assigned',
      }),
    ];

    const outcomes = await processBatch(mails, TPBANK_TMS_CONFIG);
    expect(outcomes.map((o) => o.lifecycle)).toEqual([
      'THIEU_TRUONG_BAT_BUOC',
      'TAO_MOI',
      'TAO_MOI',
      'THIEU_TRUONG_BAT_BUOC',
    ]);
    expect(outcomes.map((o) => o.queueReason)).toEqual([
      'THIEU_TRUONG_BAT_BUOC',
      null,
      null,
      'THIEU_TRUONG_BAT_BUOC',
    ]);
    expect(outcomes[0]?.table.faultStartTime).toBeNull();
    expect(outcomes[0]?.repeat).toEqual({ repeat: false, sameProblem: null });
    expect(outcomes[1]?.repeat).toEqual({ repeat: false, sameProblem: null });
    expect(outcomes[2]?.repeat).toEqual({ repeat: false, sameProblem: null });
    expect(outcomes[3]?.table.faultStartTime).toBeNull();
    expect(outcomes[3]?.repeat).toEqual({ repeat: false, sameProblem: null });
  });

  it('enforces exact 24-hour repeat window boundary across TAO_MOI emails in processBatch', async () => {
    const mails: InputMail[] = [
      buildSyntheticMail({
        file: '01-inc1.eml',
        date: 'Tue, 08 Dec 2026 08:00:00 +0700',
        atmId: '00900081',
        referenceNo: 'INC26120890000081',
        startDate: '08-Dec-2026 08:00:00',
        problem: 'Dispenser - Error',
      }),
      buildSyntheticMail({
        file: '02-inc2-exact-24h.eml',
        date: 'Wed, 09 Dec 2026 08:00:00 +0700',
        atmId: '00900081',
        referenceNo: 'INC26120990000082',
        startDate: '09-Dec-2026 08:00:00',
        problem: 'Dispenser - Error',
      }),
      buildSyntheticMail({
        file: '03-inc3-over-48h-from-1-over-24h-from-2.eml',
        date: 'Thu, 10 Dec 2026 08:00:01 +0700',
        atmId: '00900081',
        referenceNo: 'INC26121090000083',
        startDate: '10-Dec-2026 08:00:01',
        problem: 'Dispenser - Error',
      }),
    ];

    const outcomes = await processBatch(mails, TPBANK_TMS_CONFIG);
    expect(outcomes[0]?.repeat).toEqual({ repeat: false, sameProblem: null });
    expect(outcomes[1]?.repeat).toEqual({ repeat: true, sameProblem: true });
    expect(outcomes[2]?.repeat).toEqual({ repeat: false, sameProblem: null });
  });

  it('places emails missing Date header at the end of the batch without throwing, and breaks ties by file name', async () => {
    const incMissingDate = 'INC26120890000090';
    const incSameDate = 'INC26120890000091';

    const mails: InputMail[] = [
      // Missing Date placed first in input, should run after dated Assigned -> becomes DONG_TMS
      buildSyntheticMail({
        file: 'b-no-date-close.eml',
        date: null,
        referenceNo: incMissingDate,
        step: 'Close',
      }),
      // Another missing Date with earlier filename 'a-...' -> runs before 'b-no-date-close.eml'
      buildSyntheticMail({
        file: 'a-no-date-arrived.eml',
        date: null,
        referenceNo: incMissingDate,
        step: 'Arrived',
      }),
      buildSyntheticMail({
        file: 'c-dated-assigned.eml',
        date: 'Tue, 08 Dec 2026 10:00:00 +0700',
        referenceNo: incMissingDate,
        step: 'Assigned',
      }),
      // Tie-breaker on identical Date: '02-close.eml' vs '01-assigned.eml'
      buildSyntheticMail({
        file: '02-same-date-close.eml',
        date: 'Tue, 08 Dec 2026 08:00:00 +0700',
        referenceNo: incSameDate,
        step: 'Close',
      }),
      buildSyntheticMail({
        file: '01-same-date-assigned.eml',
        date: 'Tue, 08 Dec 2026 08:00:00 +0700',
        referenceNo: incSameDate,
        step: 'Assigned',
      }),
    ];

    const outcomes = await processBatch(mails, TPBANK_TMS_CONFIG);
    expect(outcomes[0]?.headerDate).toBeNull();
    expect(outcomes[0]?.lifecycle).toBe('DONG_TMS');
    expect(outcomes[1]?.headerDate).toBeNull();
    expect(outcomes[1]?.lifecycle).toBe('TMS_ARRIVED');
    expect(outcomes[2]?.lifecycle).toBe('TAO_MOI');
    expect(outcomes[3]?.lifecycle).toBe('DONG_TMS');
    expect(outcomes[4]?.lifecycle).toBe('TAO_MOI');
  });

  it('treats an assignment without Date as sent after every dated Close, but not after an undated one', async () => {
    const run = async (referenceNo: string, closeDate: string | null) => {
      const outcomes = await processBatch(
        [
          buildSyntheticMail({ file: '01-assigned.eml', referenceNo }),
          buildSyntheticMail({ file: '02-close.eml', date: closeDate, referenceNo, step: 'Close' }),
          buildSyntheticMail({ file: '03-no-date-resend.eml', date: null, referenceNo }),
        ],
        TPBANK_TMS_CONFIG,
      );
      return outcomes.map((o) => o.lifecycle);
    };

    expect(await run('INC26120890000092', 'Tue, 08 Dec 2026 09:00:00 +0700')).toEqual([
      'TAO_MOI',
      'DONG_TMS',
      'CAP_NHAT_GUI_LAI',
    ]);
    expect(await run('INC26120890000093', null)).toEqual(['TAO_MOI', 'DONG_TMS', 'BO_TRUNG']);
  });

  it('keeps mails without Start Date in the chain of their INC', async () => {
    const noStartFirst = { referenceNo: 'INC26120890000071', startDate: 'N/A' };
    const noStartResend = { referenceNo: 'INC26120890000072', startDate: 'N/A' };
    const at = (minute: string) => `Tue, 08 Dec 2026 08:${minute}:00 +0700`;

    const outcomes = await processBatch(
      [
        buildSyntheticMail({ file: '01.eml', date: at('00'), ...noStartFirst }),
        buildSyntheticMail({ file: '02.eml', date: at('10'), ...noStartFirst, step: 'Close' }),
        buildSyntheticMail({
          file: '03.eml',
          date: at('20'),
          referenceNo: 'INC26120890000072',
          problem: 'Laser Printer - Jammed',
        }),
        buildSyntheticMail({ file: '04.eml', date: at('30'), ...noStartResend }),
      ],
      TPBANK_TMS_CONFIG,
    );

    expect(outcomes.map((o) => [o.lifecycle, o.queueReason])).toEqual([
      ['THIEU_TRUONG_BAT_BUOC', 'THIEU_TRUONG_BAT_BUOC'],
      ['GAN_CHO', null],
      ['LOAI_LOI_CAN_DUYET', 'LOAI_LOI_CAN_DUYET'],
      ['GAN_CHO', null],
    ]);
  });

  it('makes a D10 review fault resend wait and keeps BO_QUA / HANG_DOI_TAY out of lifecycle and repeat state', async () => {
    const mails: InputMail[] = [
      buildSyntheticMail({
        file: '01-re-skip.eml',
        date: 'Tue, 08 Dec 2026 07:00:00 +0700',
        subject: 'Re: TPBank KPSC VTM HN 00900095',
        atmId: '00900095',
        referenceNo: 'INC26120890000095',
        step: 'Assigned',
      }),
      buildSyntheticMail({
        file: '02-dmarc-fail.eml',
        date: 'Tue, 08 Dec 2026 07:30:00 +0700',
        dmarc: 'fail',
        atmId: '00900095',
        referenceNo: 'INC26120890000095',
        step: 'Assigned',
      }),
      buildSyntheticMail({
        file: '03-d10-first.eml',
        date: 'Tue, 08 Dec 2026 08:00:00 +0700',
        atmId: '00900095',
        referenceNo: 'INC26120890000096',
        problem: 'Laser Printer - Jammed',
        step: 'Assigned',
      }),
      buildSyntheticMail({
        file: '04-d10-resend.eml',
        date: 'Tue, 08 Dec 2026 08:30:00 +0700',
        atmId: '00900095',
        referenceNo: 'INC26120890000096',
        problem: 'Laser Printer - Jammed',
        step: 'Assigned',
      }),
      buildSyntheticMail({
        file: '05-normal-new-inc.eml',
        date: 'Tue, 08 Dec 2026 09:00:00 +0700',
        atmId: '00900095',
        referenceNo: 'INC26120890000095',
        startDate: '08-Dec-2026 09:00:00',
        problem: 'Dispenser - Error',
        step: 'Assigned',
      }),
    ];

    const outcomes = await processBatch(mails, TPBANK_TMS_CONFIG);
    // 01: BO_QUA
    expect(outcomes[0]?.lifecycle).toBeNull();
    expect(outcomes[0]?.queueReason).toBeNull();
    expect(outcomes[0]?.repeat).toEqual({ repeat: false, sameProblem: null });
    // 02: HANG_DOI_TAY (XAC_THUC_THAT_BAI), still extracts table fields
    expect(outcomes[1]?.lifecycle).toBeNull();
    expect(outcomes[1]?.queueReason).toBe('XAC_THUC_THAT_BAI');
    expect(outcomes[1]?.table.terminalNo).toBe('00900095');
    expect(outcomes[1]?.repeat).toEqual({ repeat: false, sameProblem: null });
    // 03: LOAI_LOI_CAN_DUYET, 04: waits for it
    expect(outcomes[2]?.lifecycle).toBe('LOAI_LOI_CAN_DUYET');
    expect(outcomes[2]?.queueReason).toBe('LOAI_LOI_CAN_DUYET');
    expect(outcomes[3]?.lifecycle).toBe('GAN_CHO');
    expect(outcomes[3]?.queueReason).toBeNull();
    // 05: TAO_MOI without repeat (neither 01, 02, 03, nor 04 added a PriorTicket or joined its INC)
    expect(outcomes[4]?.lifecycle).toBe('TAO_MOI');
    expect(outcomes[4]?.queueReason).toBeNull();
    expect(outcomes[4]?.repeat).toEqual({ repeat: false, sameProblem: null });
  });

  it('re-exports the full public API from src/index.ts', () => {
    expect(typeof readEml).toBe('function');
    expect(typeof readHeaders).toBe('function');
    expect(typeof parseAuthResults).toBe('function');
    expect(typeof filterSource).toBe('function');
    expect(typeof extractTables).toBe('function');
    expect(typeof cellLines).toBe('function');
    expect(typeof documentLines).toBe('function');
    expect(typeof parseTableFields).toBe('function');
    expect(typeof parseTower).toBe('function');
    expect(typeof parseIntro).toBe('function');
    expect(typeof resolveFaultName).toBe('function');
    expect(typeof matchesReviewRules).toBe('function');
    expect(typeof ownQueueReason).toBe('function');
    expect(typeof incidentMailOf).toBe('function');
    expect(typeof replayIncident).toBe('function');
    expect(typeof normalizePhone).toBe('function');
    expect(typeof parseContactLine).toBe('function');
    expect(typeof primaryContact).toBe('function');
    expect(typeof trialStateOf).toBe('function');
    expect(typeof queueReasonOf).toBe('function');
    expect(typeof checkRepeat).toBe('function');
    expect(typeof processBatch).toBe('function');
    expect(Array.isArray(DEFAULT_REVIEW_RULES)).toBe(true);
    expect(typeof parserConfigFrom).toBe('function');
    expect(TPBANK_TMS_TEMPLATE.fields.terminal_no.column).toBe('ATM ID');
    expect(TPBANK_TMS_CONFIG.repeatWindowHours).toBe(24);
  });
});
