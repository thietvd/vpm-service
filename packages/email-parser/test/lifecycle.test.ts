import { describe, expect, it } from 'vitest';
import { checkRepeat, incidentMailOf, ownQueueReason, queueReasonOf } from '../src/lifecycle.js';
import type {
  IncidentSource,
  Lifecycle,
  OwnReason,
  PriorTicket,
  SourceFilterResult,
} from '../src/types.js';

function makeSource(overrides: Partial<IncidentSource> = {}): IncidentSource {
  return {
    hasFieldTable: true,
    stepValid: true,
    step: 'Assigned',
    referenceNo: 'INC26120890000001',
    terminalNo: '00900001',
    faultStartTime: '2026-12-08T08:00:00+07:00',
    problemLines: ['Dispenser - The device is inoperable'],
    ...overrides,
  };
}

function makeFilter(overrides: Partial<SourceFilterResult> = {}): SourceFilterResult {
  return {
    action: 'DAT_LOC',
    reason: null,
    sender: 'support.vhml@tpb.com.vn',
    senderOk: true,
    subjectOk: true,
    isReFw: false,
    auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
    ...overrides,
  };
}

const NO_FIELDS = { referenceNo: null, terminalNo: null, faultStartTime: null };

describe('ownQueueReason', () => {
  it.each<[string, Partial<IncidentSource>, OwnReason | null]>([
    [
      'no field table, checked first',
      { hasFieldTable: false, stepValid: false, step: '', ...NO_FIELDS },
      'KHONG_KHOP_MAU',
    ],
    [
      'unknown step, checked before the fields',
      { stepValid: false, step: 'Opening', ...NO_FIELDS },
      'BUOC_TMS_LA',
    ],
    ['Assigned without referenceNo', { referenceNo: null }, 'THIEU_TRUONG_BAT_BUOC'],
    [
      'Arrived without referenceNo',
      { step: 'Arrived', referenceNo: null },
      'THIEU_TRUONG_BAT_BUOC',
    ],
    ['Close without referenceNo', { step: 'Close', referenceNo: null }, 'THIEU_TRUONG_BAT_BUOC'],
    ['Assigned without terminalNo', { terminalNo: null }, 'THIEU_TRUONG_BAT_BUOC'],
    [
      'In Progress without terminalNo',
      { step: 'In Progress', terminalNo: null },
      'THIEU_TRUONG_BAT_BUOC',
    ],
    ['Assigned without faultStartTime', { faultStartTime: null }, 'THIEU_TRUONG_BAT_BUOC'],
    [
      'In Progress without faultStartTime',
      { step: 'In Progress', faultStartTime: null },
      'THIEU_TRUONG_BAT_BUOC',
    ],
    [
      'Arrived with only referenceNo',
      { step: 'Arrived', terminalNo: null, faultStartTime: null },
      null,
    ],
    [
      'Pending Arrival with only referenceNo',
      { step: 'Pending Arrival', terminalNo: null, faultStartTime: null },
      null,
    ],
    ['Close without faultStartTime', { step: 'Close', faultStartTime: null }, null],
    [
      'Close with only referenceNo',
      { step: 'Close', terminalNo: null, faultStartTime: null },
      null,
    ],
    ['complete Assigned', {}, null],
  ])('T05-09 %s', (_name, overrides, want) => {
    expect(ownQueueReason(makeSource(overrides))).toBe(want);
  });
});

describe('incidentMailOf', () => {
  const meta = {
    key: 'mail-1',
    receivedAt: 2,
    headerDate: 1,
    isReviewFault: true,
    blocked: true,
  };

  it('keeps the metadata and joins every Problem line with a newline', () => {
    const source = makeSource({ step: 'In Progress', problemLines: ['Lỗi Cam Face ID', 'Left'] });

    expect(incidentMailOf(source, 'Left ghi chu', meta)).toEqual({
      ...meta,
      step: 'In Progress',
      problemKey: 'Lỗi Cam Face ID\nLeft',
      towerKey: 'Left ghi chu',
      missingFields: false,
    });
  });

  it('sets missingFields only for an assignment', () => {
    const noDate = { faultStartTime: null };
    expect(incidentMailOf(makeSource(noDate), 'Left', meta)?.missingFields).toBe(true);
    expect(incidentMailOf(makeSource({ ...noDate, step: 'Close' }), 'Left', meta)).toEqual({
      ...meta,
      step: 'Close',
      problemKey: 'Dispenser - The device is inoperable',
      towerKey: 'Left',
      missingFields: false,
    });
  });

  it.each<[string, Partial<IncidentSource>]>([
    ['there is no field table', { hasFieldTable: false }],
    ['the step is unknown', { stepValid: false, step: 'Opening' }],
    ['referenceNo is missing', { referenceNo: null }],
  ])('returns null when %s', (_name, overrides) => {
    expect(incidentMailOf(makeSource(overrides), 'Left', meta)).toBeNull();
  });
});

describe('queueReasonOf', () => {
  it('returns filter.reason when filter.action is HANG_DOI_TAY', () => {
    const dmarcFilter = makeFilter({
      action: 'HANG_DOI_TAY',
      reason: 'XAC_THUC_THAT_BAI',
    });
    expect(queueReasonOf(dmarcFilter, null)).toBe('XAC_THUC_THAT_BAI');
  });

  it('returns lifecycle code when lifecycle is one of the 4 manual queue lifecycles', () => {
    const filter = makeFilter({ action: 'DAT_LOC', reason: null });
    const queueLifecycles: Lifecycle[] = [
      'KHONG_KHOP_MAU',
      'BUOC_TMS_LA',
      'THIEU_TRUONG_BAT_BUOC',
      'LOAI_LOI_CAN_DUYET',
    ];
    for (const lc of queueLifecycles) {
      expect(queueReasonOf(filter, lc)).toBe(lc);
    }
  });

  it('returns null for non-queue lifecycles', () => {
    const filter = makeFilter({ action: 'DAT_LOC', reason: null });
    const normalLifecycles: Lifecycle[] = [
      'TAO_MOI',
      'CAP_NHAT_GUI_LAI',
      'BO_TRUNG',
      'TMS_ARRIVED',
      'TMS_PENDING_ARRIVAL',
      'DONG_TMS',
      'TMS_KHONG_KHOP',
      'GAN_CHO',
    ];
    for (const lc of normalLifecycles) {
      expect(queueReasonOf(filter, lc)).toBeNull();
    }
  });

  it('returns null when filter.action is BO_QUA and lifecycle is null', () => {
    const skipFilter = makeFilter({ action: 'BO_QUA', reason: 'RE_FW' });
    expect(queueReasonOf(skipFilter, null)).toBeNull();
  });
});

describe('checkRepeat', () => {
  it('detects repeat within 10.9 hours with same problemFirstLine', () => {
    const prior: PriorTicket[] = [
      {
        referenceNo: 'INC26120890000031',
        faultStartTime: '2026-12-08T08:05:32+07:00',
        problemFirstLine: 'Dispenser - The device is inoperable due to a hardware error',
      },
    ];
    const current: PriorTicket = {
      referenceNo: 'INC26120890000037',
      faultStartTime: '2026-12-08T18:57:11+07:00',
      problemFirstLine: 'Dispenser - The device is inoperable due to a hardware error',
    };

    expect(checkRepeat(current, prior, 24)).toEqual({
      repeat: true,
      sameProblem: true,
    });
  });

  it('detects repeat within 7.9 hours with different problemFirstLine', () => {
    const prior: PriorTicket[] = [
      {
        referenceNo: 'INC26120890000035',
        faultStartTime: '2026-12-08T14:20:57+07:00',
        problemFirstLine: 'Máy phát hành thẻ lỗi bước trả thẻ',
      },
    ];
    const current: PriorTicket = {
      referenceNo: 'INC26120890000041',
      faultStartTime: '2026-12-08T22:15:01+07:00',
      problemFirstLine:
        'Card Reader|Card Reader (Non NCR) - The media state cannot be determined with the device in its current state',
    };

    expect(checkRepeat(current, prior, 24)).toEqual({
      repeat: true,
      sameProblem: false,
    });
  });

  it('returns { repeat: false, sameProblem: null } when delta is 25 hours', () => {
    const prior: PriorTicket[] = [
      {
        referenceNo: 'INC26120790000001',
        faultStartTime: '2026-12-07T08:00:00+07:00',
        problemFirstLine: 'Lost Communications',
      },
    ];
    const current: PriorTicket = {
      referenceNo: 'INC26120890000002',
      faultStartTime: '2026-12-08T09:00:00+07:00',
      problemFirstLine: 'Lost Communications',
    };

    expect(checkRepeat(current, prior, 24)).toEqual({
      repeat: false,
      sameProblem: null,
    });
  });

  it('ignores priors with the same referenceNo', () => {
    const prior: PriorTicket[] = [
      {
        referenceNo: 'INC26120890000001',
        faultStartTime: '2026-12-08T08:00:00+07:00',
        problemFirstLine: 'Lost Communications',
      },
    ];
    const current: PriorTicket = {
      referenceNo: 'INC26120890000001',
      faultStartTime: '2026-12-08T10:00:00+07:00',
      problemFirstLine: 'Lost Communications',
    };

    expect(checkRepeat(current, prior, 24)).toEqual({
      repeat: false,
      sameProblem: null,
    });
  });

  it('includes the exact 24-hour boundary (|delta| === 24h) in both directions and excludes 24h + 1s', () => {
    const prior: PriorTicket[] = [
      {
        referenceNo: 'INC26120890000001',
        faultStartTime: '2026-12-08T08:00:00+07:00',
        problemFirstLine: 'Dispenser - Error',
      },
    ];

    const exactPlus24h: PriorTicket = {
      referenceNo: 'INC26120990000002',
      faultStartTime: '2026-12-09T08:00:00+07:00',
      problemFirstLine: 'Dispenser - Error',
    };
    expect(checkRepeat(exactPlus24h, prior, 24)).toEqual({
      repeat: true,
      sameProblem: true,
    });

    const exactMinus24h: PriorTicket = {
      referenceNo: 'INC26120790000000',
      faultStartTime: '2026-12-07T08:00:00+07:00',
      problemFirstLine: 'Other Error',
    };
    expect(checkRepeat(exactMinus24h, prior, 24)).toEqual({
      repeat: true,
      sameProblem: false,
    });

    const over24hByOneSec: PriorTicket = {
      referenceNo: 'INC26120990000003',
      faultStartTime: '2026-12-09T08:00:01+07:00',
      problemFirstLine: 'Dispenser - Error',
    };
    expect(checkRepeat(over24hByOneSec, prior, 24)).toEqual({
      repeat: false,
      sameProblem: null,
    });
  });

  it('evaluates sameProblem only against priors within the repeat window', () => {
    const prior: PriorTicket[] = [
      {
        referenceNo: 'INC26120190000001',
        faultStartTime: '2026-12-01T08:00:00+07:00',
        problemFirstLine: 'Same Problem Outside Window',
      },
      {
        referenceNo: 'INC26120890000002',
        faultStartTime: '2026-12-08T08:00:00+07:00',
        problemFirstLine: 'Different Problem Inside Window',
      },
    ];
    const current: PriorTicket = {
      referenceNo: 'INC26120890000003',
      faultStartTime: '2026-12-08T12:00:00+07:00',
      problemFirstLine: 'Same Problem Outside Window',
    };

    expect(checkRepeat(current, prior, 24)).toEqual({
      repeat: true,
      sameProblem: false,
    });
  });

  it('sets sameProblem=true if any prior within the window has the same problemFirstLine regardless of order', () => {
    const priorsDifferentFirst: PriorTicket[] = [
      {
        referenceNo: 'INC26120890000011',
        faultStartTime: '2026-12-08T08:00:00+07:00',
        problemFirstLine: 'Other Problem',
      },
      {
        referenceNo: 'INC26120890000012',
        faultStartTime: '2026-12-08T09:00:00+07:00',
        problemFirstLine: 'Target Problem',
      },
    ];
    const current: PriorTicket = {
      referenceNo: 'INC26120890000013',
      faultStartTime: '2026-12-08T10:00:00+07:00',
      problemFirstLine: 'Target Problem',
    };

    expect(checkRepeat(current, priorsDifferentFirst, 24)).toEqual({
      repeat: true,
      sameProblem: true,
    });
    expect(checkRepeat(current, [...priorsDifferentFirst].reverse(), 24)).toEqual({
      repeat: true,
      sameProblem: true,
    });
  });
});
