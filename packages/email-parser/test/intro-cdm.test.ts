import { isDeepStrictEqual } from 'node:util';
import { describe, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { introLines, parseIntro } from '../src/intro.js';

const INTRO = 'Máy CDM HN CHI NHANH 03 00900003 đang lỗi Kẹt tiền phân loại lỗi Cash Jam';

describe('T376 intro of form c', () => {
  it('T376-89 reads an intro that starts with CDM, as a line and in a layout table', () => {
    const expected = {
      introText: INTRO,
      introForm: 'c',
      introFaultName: 'Kẹt tiền',
      faultCategory: 'Cash Jam',
    };
    expectSafe(
      isDeepStrictEqual(parseIntro(['Dear all', INTRO]), expected),
      'T376-89: the intro of a CDM is read wrongly from a line',
    );
    const html = `<table><tr><td>Dear all</td></tr><tr><td>${INTRO}</td></tr></table>`;
    expectSafe(
      isDeepStrictEqual(parseIntro(introLines(html)), expected),
      'T376-89: the intro of a CDM is read wrongly from a table',
    );
  });

  it('T376-89 does not read another kind of machine as form c', () => {
    const other = INTRO.replace('CDM', 'XYZ');
    expectSafe(
      isDeepStrictEqual(parseIntro([other]), {
        introText: other,
        introForm: null,
        introFaultName: '',
        faultCategory: 'Cash Jam',
      }),
      'T376-89: another kind of machine must have no form',
    );
  });
});
