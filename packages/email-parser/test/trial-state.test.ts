import type { ManualQueueReason } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { TPBANK_TMS_CONFIG } from '../src/config.js';
import { ownQueueReason } from '../src/lifecycle.js';
import { processBatch } from '../src/process-batch.js';
import { trialStateOf, type TrialStateInput } from '../src/trial-state.js';
import { loadSamples } from './load-samples.js';

const BASE: TrialStateInput = {
  filterReason: null,
  ownReason: null,
  step: 'Assigned',
  lifecycle: 'TAO_MOI',
  matchReason: null,
};

describe('trialStateOf', () => {
  it.each<[string, Partial<TrialStateInput>, ManualQueueReason]>([
    [
      'row 1: DMARC failure wins over everything else',
      {
        filterReason: 'XAC_THUC_THAT_BAI',
        ownReason: 'KHONG_KHOP_MAU',
        lifecycle: null,
        matchReason: 'NHIEU_THIET_BI',
      },
      'XAC_THUC_THAT_BAI',
    ],
    [
      'row 3: no field table',
      { ownReason: 'KHONG_KHOP_MAU', step: '', lifecycle: 'KHONG_KHOP_MAU' },
      'KHONG_KHOP_MAU',
    ],
    [
      'row 3: unknown step',
      { ownReason: 'BUOC_TMS_LA', step: 'Opening', lifecycle: 'BUOC_TMS_LA' },
      'BUOC_TMS_LA',
    ],
    [
      'row 3: missing field wins over the device match',
      {
        ownReason: 'THIEU_TRUONG_BAT_BUOC',
        lifecycle: 'THIEU_TRUONG_BAT_BUOC',
        matchReason: 'KHONG_TIM_THAY_THIET_BI',
      },
      'THIEU_TRUONG_BAT_BUOC',
    ],
    [
      'row 4: device not found',
      { matchReason: 'KHONG_TIM_THAY_THIET_BI' },
      'KHONG_TIM_THAY_THIET_BI',
    ],
    [
      'row 4: several devices, In Progress',
      { step: 'In Progress', matchReason: 'NHIEU_THIET_BI' },
      'NHIEU_THIET_BI',
    ],
    ['row 4: other customer', { matchReason: 'KHAC_KHACH_HANG' }, 'KHAC_KHACH_HANG'],
    [
      'row 4: D10 with several devices',
      { lifecycle: 'LOAI_LOI_CAN_DUYET', matchReason: 'NHIEU_THIET_BI' },
      'NHIEU_THIET_BI',
    ],
  ])('T05-10 %s -> HANG_DOI_TAY', (_name, input, reason) => {
    expect(trialStateOf({ ...BASE, ...input })).toEqual({ state: 'HANG_DOI_TAY', reason });
  });

  it.each<[string, Partial<TrialStateInput>]>([
    ['row 2: waiting', { lifecycle: 'GAN_CHO' }],
    [
      'row 2: waiting with a missing field',
      { lifecycle: 'GAN_CHO', ownReason: 'THIEU_TRUONG_BAT_BUOC' },
    ],
    [
      'row 2: waiting without a device',
      { lifecycle: 'GAN_CHO', matchReason: 'KHONG_TIM_THAY_THIET_BI' },
    ],
    [
      'row 5: Close without a device',
      { step: 'Close', lifecycle: 'TMS_KHONG_KHOP', matchReason: 'KHONG_TIM_THAY_THIET_BI' },
    ],
    ['row 5: new incident', {}],
    ['row 5: D10', { lifecycle: 'LOAI_LOI_CAN_DUYET' }],
  ])('T05-10 %s -> DA_PHAN_TICH', (_name, input) => {
    expect(trialStateOf({ ...BASE, ...input })).toEqual({ state: 'DA_PHAN_TICH', reason: null });
  });

  it('T05-12 gives the expected states for the 70 samples when every device matches', async () => {
    const outcomes = await processBatch(loadSamples(), TPBANK_TMS_CONFIG);
    const counts: Record<string, number> = {};

    for (const o of outcomes) {
      let result: { state: string; reason: string | null };
      if (o.filter.action === 'BO_QUA') {
        result = { state: 'BO_QUA', reason: o.filter.reason };
      } else {
        result = trialStateOf({
          filterReason: o.filter.reason === 'XAC_THUC_THAT_BAI' ? o.filter.reason : null,
          ownReason: ownQueueReason(o.table),
          step: o.table.step,
          lifecycle: o.lifecycle,
          matchReason: null,
        });
      }
      const label = [result.state, result.reason].filter(Boolean).join(' ');
      counts[label] = (counts[label] ?? 0) + 1;
    }

    expect(counts).toEqual({
      DA_PHAN_TICH: 62,
      'HANG_DOI_TAY KHONG_KHOP_MAU': 2,
      'HANG_DOI_TAY BUOC_TMS_LA': 2,
      'HANG_DOI_TAY XAC_THUC_THAT_BAI': 1,
      'BO_QUA RE_FW': 2,
      'BO_QUA NGUOI_GUI_LA': 1,
    });
  });
});
