import { describe, expect, it } from 'vitest';
import { checkRepeat, decideLifecycle, incSnapshot, queueReasonOf } from '../src/lifecycle.js';
import type {
  IncSnapshot,
  Lifecycle,
  PriorTicket,
  SourceFilterResult,
  TableFields,
  TowerResult,
} from '../src/types.js';

function makeTable(overrides: Partial<TableFields> = {}): TableFields {
  const problemLines = overrides.problemLines ?? ['Dispenser - The device is inoperable'];
  const step = overrides.step ?? 'Assigned';
  return {
    hasFieldTable: true,
    terminalNo: '00900001',
    referenceNo: 'INC26120890000001',
    machineType: 'VTM',
    locationTag: 'HN',
    address: 'So 1 Duong Mau 01, Phuong Mau, Ha Noi',
    contacts: ['Nguyen Van A01 - 0900000001 - contact01@example.com'],
    hasPrimaryContact: true,
    stepRaw: step,
    step,
    stepMultiLine: false,
    stepValid: true,
    problemLines,
    problemFirstLine: problemLines[0] ?? '',
    towerCell: 'Left',
    events: [],
    eventsCount: 0,
    emailType: 'NGUOI_NHAP',
    faultStartTime: '2026-12-08T08:00:00+07:00',
    ...overrides,
  };
}

function makeTower(overrides: Partial<TowerResult> = {}): TowerResult {
  return {
    tower: 'LEFT',
    towerNote: null,
    towerInferred: false,
    towerRawKind: 'EXACT',
    towerKey: 'Left',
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

describe('incSnapshot', () => {
  it('joins problemLines with newline and preserves towerKey and closedSeen', () => {
    const table = makeTable({ problemLines: ['Lỗi Cam Face ID', 'Left'] });
    const tower = makeTower({ towerKey: 'Left ghi chu' });

    expect(incSnapshot(table, tower, false)).toEqual({
      problemKey: 'Lỗi Cam Face ID\nLeft',
      towerKey: 'Left ghi chu',
      closedSeen: false,
    });

    expect(incSnapshot(table, tower, true)).toEqual({
      problemKey: 'Lỗi Cam Face ID\nLeft',
      towerKey: 'Left ghi chu',
      closedSeen: true,
    });
  });
});

describe('decideLifecycle (all 11 branches and edge cases)', () => {
  const baseSnap: IncSnapshot = {
    problemKey: 'Dispenser - The device is inoperable',
    towerKey: 'Left',
    closedSeen: false,
  };

  it('1. returns KHONG_KHOP_MAU when hasFieldTable is false', () => {
    const table = makeTable({
      hasFieldTable: false,
      terminalNo: null,
      referenceNo: null,
      step: '',
      stepValid: false,
    });
    expect(decideLifecycle(table, false, undefined, incSnapshot(table, makeTower(), false))).toBe(
      'KHONG_KHOP_MAU',
    );
  });

  it('2. returns BUOC_TMS_LA when stepValid is false (even if INC snapshot exists)', () => {
    const table = makeTable({ step: 'Opening', stepValid: false });
    const current = incSnapshot(table, makeTower(), false);
    expect(decideLifecycle(table, false, undefined, current)).toBe('BUOC_TMS_LA');
    expect(decideLifecycle(table, false, baseSnap, current)).toBe('BUOC_TMS_LA');
  });

  it('3a. returns THIEU_TRUONG_BAT_BUOC when Close or Assigned is missing referenceNo', () => {
    const closeNoRef = makeTable({ step: 'Close', referenceNo: null });
    expect(
      decideLifecycle(closeNoRef, false, undefined, incSnapshot(closeNoRef, makeTower(), false)),
    ).toBe('THIEU_TRUONG_BAT_BUOC');

    const arrivedNoRef = makeTable({ step: 'Arrived', referenceNo: null });
    expect(
      decideLifecycle(arrivedNoRef, false, baseSnap, incSnapshot(arrivedNoRef, makeTower(), false)),
    ).toBe('THIEU_TRUONG_BAT_BUOC');

    const assignedNoRef = makeTable({ step: 'Assigned', referenceNo: null });
    expect(
      decideLifecycle(
        assignedNoRef,
        false,
        undefined,
        incSnapshot(assignedNoRef, makeTower(), false),
      ),
    ).toBe('THIEU_TRUONG_BAT_BUOC');
  });

  it('3b. returns THIEU_TRUONG_BAT_BUOC when Assigned or In Progress is missing terminalNo, but not for Close/Arrived/Pending Arrival', () => {
    const assignedNoTerm = makeTable({ step: 'Assigned', terminalNo: null });
    expect(
      decideLifecycle(
        assignedNoTerm,
        false,
        undefined,
        incSnapshot(assignedNoTerm, makeTower(), false),
      ),
    ).toBe('THIEU_TRUONG_BAT_BUOC');

    const inProgressNoTerm = makeTable({ step: 'In Progress', terminalNo: null });
    expect(
      decideLifecycle(
        inProgressNoTerm,
        false,
        undefined,
        incSnapshot(inProgressNoTerm, makeTower(), false),
      ),
    ).toBe('THIEU_TRUONG_BAT_BUOC');

    const closeNoTerm = makeTable({ step: 'Close', terminalNo: null });
    expect(
      decideLifecycle(closeNoTerm, false, baseSnap, incSnapshot(closeNoTerm, makeTower(), false)),
    ).toBe('DONG_TMS');
  });

  it('4. returns TAO_MOI for first Assigned or In Progress when not a D10 review fault', () => {
    const assigned = makeTable({ step: 'Assigned' });
    expect(
      decideLifecycle(assigned, false, undefined, incSnapshot(assigned, makeTower(), false)),
    ).toBe('TAO_MOI');

    const inProgress = makeTable({ step: 'In Progress' });
    expect(
      decideLifecycle(inProgress, false, undefined, incSnapshot(inProgress, makeTower(), false)),
    ).toBe('TAO_MOI');
  });

  it('5. returns LOAI_LOI_CAN_DUYET for first Assigned or In Progress when isReviewFault is true', () => {
    const assigned = makeTable({
      step: 'Assigned',
      problemLines: ['Laser Printer - A4 Printer Error'],
    });
    expect(
      decideLifecycle(assigned, true, undefined, incSnapshot(assigned, makeTower(), false)),
    ).toBe('LOAI_LOI_CAN_DUYET');
  });

  it('6a. returns CAP_NHAT_GUI_LAI on resend when full Problem text changes (even only on second line) or Tower changes', () => {
    const last: IncSnapshot = {
      problemKey: 'Lỗi Cam Face ID\nLeft',
      towerKey: 'Left',
      closedSeen: false,
    };

    // Only second line of Problem differs
    const problemNoteChanged = makeTable({
      step: 'Assigned',
      problemLines: ['Lỗi Cam Face ID'],
    });
    expect(
      decideLifecycle(
        problemNoteChanged,
        false,
        last,
        incSnapshot(problemNoteChanged, makeTower({ towerKey: 'Left' }), false),
      ),
    ).toBe('CAP_NHAT_GUI_LAI');

    // Only raw towerKey differs (e.g. Left -> empty)
    const towerChanged = makeTable({
      step: 'In Progress',
      problemLines: ['Lỗi Cam Face ID', 'Left'],
    });
    expect(
      decideLifecycle(
        towerChanged,
        false,
        last,
        incSnapshot(towerChanged, makeTower({ towerKey: '' }), false),
      ),
    ).toBe('CAP_NHAT_GUI_LAI');
  });

  it('6b. returns CAP_NHAT_GUI_LAI on identical resend when last.closedSeen is true', () => {
    const table = makeTable({ step: 'Assigned' });
    const current = incSnapshot(table, makeTower(), false);
    const closedLast: IncSnapshot = { ...baseSnap, closedSeen: true };

    expect(decideLifecycle(table, false, closedLast, current)).toBe('CAP_NHAT_GUI_LAI');
  });

  it('7. returns BO_TRUNG on identical resend when last.closedSeen is false', () => {
    const table = makeTable({ step: 'Assigned' });
    const current = incSnapshot(table, makeTower(), false);

    expect(decideLifecycle(table, false, baseSnap, current)).toBe('BO_TRUNG');
    // Even if isReviewFault is true on an existing INC, it follows resend logic
    expect(decideLifecycle(table, true, baseSnap, current)).toBe('BO_TRUNG');
  });

  it('8. returns TMS_ARRIVED for Arrived when INC snapshot exists', () => {
    const table = makeTable({ step: 'Arrived' });
    expect(decideLifecycle(table, false, baseSnap, incSnapshot(table, makeTower(), false))).toBe(
      'TMS_ARRIVED',
    );
  });

  it('9. returns TMS_PENDING_ARRIVAL for Pending Arrival when INC snapshot exists', () => {
    const table = makeTable({ step: 'Pending Arrival' });
    expect(decideLifecycle(table, false, baseSnap, incSnapshot(table, makeTower(), false))).toBe(
      'TMS_PENDING_ARRIVAL',
    );
  });

  it('10. returns DONG_TMS for Close when INC snapshot exists', () => {
    const table = makeTable({ step: 'Close' });
    expect(decideLifecycle(table, false, baseSnap, incSnapshot(table, makeTower(), false))).toBe(
      'DONG_TMS',
    );
  });

  it('11. returns TMS_KHONG_KHOP for Arrived, Pending Arrival, or Close when no INC snapshot exists', () => {
    for (const step of ['Arrived', 'Pending Arrival', 'Close'] as const) {
      const table = makeTable({ step });
      expect(decideLifecycle(table, false, undefined, incSnapshot(table, makeTower(), false))).toBe(
        'TMS_KHONG_KHOP',
      );
    }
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
