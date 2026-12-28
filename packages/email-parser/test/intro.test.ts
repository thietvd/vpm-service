import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { introLines, parseIntro, resolveFaultName } from '../src/intro.js';

describe('introLines', () => {
  const introOf = (html: string) => parseIntro(introLines(html));

  // `500000` stands for an amount of money.
  it.each([
    ['the first cell of the mail', '<table><tr><td>500000</td></tr></table>'],
    ['the cell after "Dear"', '<table><tr><td>Dear all</td><td>500000</td></tr></table>'],
    ['cells without a closing tag', '<table><tr><td>Note<td>500000<tr><td>9</table>'],
    ['the category of a fault', '<table><tr><td>X phân loại 500000</td></tr></table>'],
    ['the cell after "Dear" in a text', '<p>Dear all</p><table><tr><td>500000</table>'],
    ['a cell with more than an intro', '<table><tr><td>500000 Máy đang lỗi X</td></tr></table>'],
    ['an intro in two cells', '<table><tr><td>Máy đang lỗi</td><td>500000</td></tr></table>'],
  ])('takes nothing else from a table: %s', (_name, html) => {
    const { introText, introForm, introFaultName, faultCategory } = introOf(html);
    expectSafe(
      introText === '' && introForm === null && introFaultName === '' && faultCategory === null,
      'the intro is not empty',
    );
  });

  it.each([
    ['in a layout table', '<table><tr><td>Dear all</td></tr><tr><td>INTRO</td></tr></table>'],
    ['in one cell with "Dear"', '<table><tr><td>Dear all<br>INTRO</td></tr></table>'],
    ['in a table, after another cell', '<table><tr><td>500000<td>INTRO</table>'],
    ['right before a table', 'Dear all<br>INTRO<table><tr><td>500000</td></tr></table>'],
    ['after a table', '<table><tr><td>500000</td></tr></table><p>INTRO</p>'],
  ])('finds an intro: %s', (_name, html) => {
    for (const intro of [
      'Máy đang lỗi Card Reader phân loại lỗi Card',
      'Máy VTM HN 01 00900001 đang lỗi Card Reader phân loại Card',
    ]) {
      const { introText, introFaultName, faultCategory } = introOf(html.replace('INTRO', intro));
      expectSafe(introText === intro, 'the intro is different');
      expectSafe(introFaultName === 'Card Reader', 'the name of the fault is different');
      expectSafe(faultCategory === 'Card', 'the category is different');
    }
  });

  it.each([
    ['in a table', (line: string) => `<table><tr><td>${line}</td></tr></table>`],
    ['outside a table', (line: string) => `<p>${line}</p>`],
  ])('a line with 50 000 spaces does not take the processor: %s', (_name, htmlOf) => {
    const spaces = ' '.repeat(50_000);
    const start = performance.now();
    introOf(htmlOf(`Máy đang${spaces}lỗi${spaces}X${spaces}phân${spaces}.`));
    introOf(htmlOf(`Máy CRS${spaces}X${spaces}.`));
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('takes the first line that is allowed; outside the tables that is any line', () => {
    const inTable = '<table><tr><td>500000</td><td>Máy đang lỗi In a table</td></tr></table>';
    expectSafe(introOf(`${inTable}Outside`).introFaultName === 'In a table', 'not the first');
    expectSafe(introOf(`Outside${inTable}`).introText === 'Outside', 'not the first');
  });
});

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
