import { describe, expect, it } from 'vitest';
import { parseIntro, resolveFaultName } from '../src/intro.js';

describe('parseIntro', () => {
  it('skips Dear greeting line and parses form a without fault category', () => {
    const result = parseIntro([
      'Dear Anh\\Chị!',
      'Máy đang lỗi Card Reader - The device is powered off',
    ]);
    expect(result).toEqual({
      introText: 'Máy đang lỗi Card Reader - The device is powered off',
      introForm: 'a',
      introFaultName: 'Card Reader - The device is powered off',
      faultCategory: null,
    });

    const anhChiNoStatus = parseIntro(['Anh\\Chị lỗi Receipt Printer - Paper out']);
    expect(anhChiNoStatus).toEqual({
      introText: 'Anh\\Chị lỗi Receipt Printer - Paper out',
      introForm: 'a',
      introFaultName: 'Receipt Printer - Paper out',
      faultCategory: null,
    });
  });

  it('parses form b with extra spaces and fault category after "phân loại lỗi"', () => {
    const result = parseIntro([
      'Máy đang  In Progress  lỗi máy 9000000002 không chụp CCCD  phân loại lỗi  IDCARD Fail',
    ]);
    expect(result).toEqual({
      introText:
        'Máy đang  In Progress  lỗi máy 9000000002 không chụp CCCD  phân loại lỗi  IDCARD Fail',
      introForm: 'b',
      introFaultName: 'máy 9000000002 không chụp CCCD',
      faultCategory: 'IDCARD Fail',
    });
  });

  it('parses form c for VTM, CDM, and CRS machine prefixes', () => {
    const vtm = parseIntro(['Máy VTM HN CHI NHANH 06 00900006 đang lỗi Lỗi giao dịch rút tiền']);
    expect(vtm).toEqual({
      introText: 'Máy VTM HN CHI NHANH 06 00900006 đang lỗi Lỗi giao dịch rút tiền',
      introForm: 'c',
      introFaultName: 'Lỗi giao dịch rút tiền',
      faultCategory: null,
    });

    const crs = parseIntro([
      'Máy CRS HCM CHI NHANH 01 60900001 đang lỗi Kẹt tiền phân loại  Cash Jam',
    ]);
    expect(crs).toEqual({
      introText: 'Máy CRS HCM CHI NHANH 01 60900001 đang lỗi Kẹt tiền phân loại  Cash Jam',
      introForm: 'c',
      introFaultName: 'Kẹt tiền',
      faultCategory: 'Cash Jam',
    });
  });

  it('parses form d for Anh\\CHị with status and Máy đang with Pending Arrival or Completed', () => {
    const anhChiInProgress = parseIntro(['Anh\\CHị  In Progress  lỗi Deposit - X']);
    expect(anhChiInProgress).toEqual({
      introText: 'Anh\\CHị  In Progress  lỗi Deposit - X',
      introForm: 'd',
      introFaultName: 'Deposit - X',
      faultCategory: null,
    });

    const pendingArrival = parseIntro(['Máy đang  Pending Arrival  lỗi Captured card in 24 hours']);
    expect(pendingArrival).toEqual({
      introText: 'Máy đang  Pending Arrival  lỗi Captured card in 24 hours',
      introForm: 'd',
      introFaultName: 'Captured card in 24 hours',
      faultCategory: null,
    });

    const completed = parseIntro(['Anh\\Chị Completed lỗi Receipt Printer - Paper low']);
    expect(completed).toEqual({
      introText: 'Anh\\Chị Completed lỗi Receipt Printer - Paper low',
      introForm: 'd',
      introFaultName: 'Receipt Printer - Paper low',
      faultCategory: null,
    });
  });

  it('returns introForm null for unknown status or unmatched templates like eKYC/CRM', () => {
    const waiting = parseIntro(['Anh\\CHị  Waiting  lỗi Deposit - X']);
    expect(waiting).toEqual({
      introText: 'Anh\\CHị  Waiting  lỗi Deposit - X',
      introForm: null,
      introFaultName: '',
      faultCategory: null,
    });

    const ekycWithCategory = parseIntro([
      'Máy eKYC TPBank CHI NHANH 02 lỗi camera phân loại lỗi Camera Fail',
    ]);
    expect(ekycWithCategory).toEqual({
      introText: 'Máy eKYC TPBank CHI NHANH 02 lỗi camera phân loại lỗi Camera Fail',
      introForm: null,
      introFaultName: '',
      faultCategory: 'Camera Fail',
    });
  });

  it('returns empty result when lines is empty or contains only Dear lines', () => {
    expect(parseIntro([])).toEqual({
      introText: '',
      introForm: null,
      introFaultName: '',
      faultCategory: null,
    });

    expect(parseIntro(['Dear Anh/Chị,', 'DEAR Team'])).toEqual({
      introText: '',
      introForm: null,
      introFaultName: '',
      faultCategory: null,
    });
  });
});

describe('resolveFaultName', () => {
  it('prefers problemFirstLine when non-empty', () => {
    const intro = {
      introText: 'Máy đang lỗi Intro Fault',
      introForm: 'a' as const,
      introFaultName: 'Intro Fault',
      faultCategory: null,
    };
    expect(resolveFaultName('Problem Table Fault', intro)).toBe('Problem Table Fault');
  });

  it('falls back to introFaultName when problemFirstLine is empty', () => {
    const intro = {
      introText: 'Máy đang lỗi Card Dispenser - The card supply unit 2 is almost empty.',
      introForm: 'a' as const,
      introFaultName: 'Card Dispenser - The card supply unit 2 is almost empty.',
      faultCategory: null,
    };
    expect(resolveFaultName('', intro)).toBe(
      'Card Dispenser - The card supply unit 2 is almost empty.',
    );
  });
});
