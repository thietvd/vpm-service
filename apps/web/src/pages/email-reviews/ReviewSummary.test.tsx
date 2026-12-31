import '../../../test/helpers/safe-dom';
import { MantineProvider } from '@mantine/core';
import { cleanup, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { makeSummary } from '../../../test/helpers/email-reviews';
import i18n from '../../i18n';
import { vpmTheme } from '../../theme/theme';
import { ReviewSummary } from './ReviewSummary';

afterEach(cleanup);

/** Chữ của cả thẻ, bỏ thẻ `<style>` Mantine chèn vào vì lớp trong đó đổi theo lần dựng. */
function cardText(): string {
  const card = screen.getByTestId('email-reviews-summary').cloneNode(true) as HTMLElement;
  card.querySelectorAll('style').forEach((style) => style.remove());
  return card.textContent ?? '';
}

const UNMATCHED = '17 thư giao chưa khớp được máy, không nằm trong tỷ lệ.Mở hàng đợi thư';
const UNKNOWN_LINE = '18 thư của máy chưa gán dòng CRS, VTM, CDM, không nằm trong tỷ lệ.';

const FIELDS_WITH_DATA = [
  'Mã sự cố *99,0%100/101 đúngBắt buộc',
  'Máy *98,0%101/103 đúngBắt buộc',
  'Giờ lỗi *97,1%102/105 đúngBắt buộc',
  'Mô tả lỗi *96,2%103/107 đúngBắt buộc',
  'Tháp *95,4%104/109 đúngBắt buộc',
  'Liên hệ94,5%105/111 đúngTham khảo',
  'Nhánh xử lý93,8%106/113 đúngTham khảo',
];
const FIELDS_EMPTY = [
  'Mã sự cố *–0/0 đúngBắt buộc',
  'Máy *–0/0 đúngBắt buộc',
  'Giờ lỗi *–0/0 đúngBắt buộc',
  'Mô tả lỗi *–0/0 đúngBắt buộc',
  'Tháp *–0/0 đúngBắt buộc',
  'Liên hệ–0/0 đúngTham khảo',
  'Nhánh xử lý–0/0 đúngTham khảo',
];

const WARNINGS = [
  { unmatched: 0, unknown_line: 0, shown: [] },
  { unmatched: 17, unknown_line: 0, shown: [UNMATCHED] },
  { unmatched: 0, unknown_line: 18, shown: [UNKNOWN_LINE] },
  { unmatched: 17, unknown_line: 18, shown: [UNMATCHED, UNKNOWN_LINE] },
];
const VERDICTS = [
  { meets_target: true, verdict: 'Đạt' },
  { meets_target: false, verdict: 'Chưa đạt' },
  { meets_target: null, verdict: 'Chưa có dữ liệu' },
];

describe('ReviewSummary: chữ của cả thẻ, đủ mọi tổ hợp cảnh báo, kết luận và có hay chưa có số', () => {
  const cases = WARNINGS.flatMap((warning) =>
    VERDICTS.flatMap((verdict) =>
      [true, false].map((hasRates) => ({ ...warning, ...verdict, hasRates })),
    ),
  );

  it.each(cases)(
    'chưa khớp máy $unmatched, chưa gán dòng $unknown_line, đạt mục tiêu $meets_target, có số $hasRates',
    ({ unmatched, unknown_line, shown, meets_target, verdict, hasRates }) => {
      const summary = makeSummary([], {
        reviewed: 11,
        unreviewed: 12,
        stale: 13,
        total: 36,
        unmatched,
        unknown_line,
        meets_target,
      });
      if (hasRates) {
        summary.fields = summary.fields.map((field, index) => ({
          ...field,
          correct: 100 + index,
          wrong: index + 1,
          rate: (100 + index) / (101 + 2 * index),
        }));
      }
      render(
        <I18nextProvider i18n={i18n}>
          <MantineProvider theme={vpmTheme}>
            <MemoryRouter>
              <ReviewSummary summary={summary} />
            </MemoryRouter>
          </MantineProvider>
        </I18nextProvider>,
      );
      expect(cardText()).toBe(
        [
          'Tổng hợp độ chính xác',
          'Đã kiểm 11/36 thư',
          'Chưa kiểm: 12 · Cần kiểm lại: 13 · Mục tiêu: từng trường bắt buộc ≥ 97,0%',
          verdict,
          ...(hasRates ? FIELDS_WITH_DATA : FIELDS_EMPTY),
          ...shown,
        ].join(''),
      );
    },
  );
});
