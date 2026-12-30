import '../../../test/helpers/safe-dom';
import { MantineProvider } from '@mantine/core';
import { render, screen, within } from '@testing-library/react';
import type { EmailReviewItemDto } from '@vpm/shared';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  allCorrect,
  makeReviewItem,
  REVIEW_HASH_1,
  reviewSession,
  TEST_FIELDS,
} from '../../../test/helpers/email-reviews';
import { createTestQueryClient } from '../../../test/helpers/query';
import i18n from '../../i18n';
import { nextReviewView } from '../../queries/email-reviews';
import { clearMailMarks } from '../../queries/mail-marks';
import { vpmTheme } from '../../theme/theme';
import { formatUserDateTime } from '../users/user-helpers';
import { ReviewCard, type ReviewCardProps } from './ReviewCard';

let capturedIsAllowedNow: (() => boolean) | undefined;
let sourcePanelRenderCount = 0;

vi.mock('../mailbox/EmailSourcePanel', () => ({
  EmailSourcePanel: ({
    emailId,
    isAllowedNow,
  }: {
    emailId: number;
    isAllowedNow?: () => boolean;
  }) => {
    sourcePanelRenderCount += 1;
    capturedIsAllowedNow = isAllowedNow;
    return <div data-testid={`mock-source-panel-${emailId}`}>mock-source</div>;
  },
}));

function countText(needle: string, container: HTMLElement = document.body): number {
  const text = container.textContent ?? '';
  return needle.length === 0 ? 0 : text.split(needle).length - 1;
}

function makeRichItem(stale: boolean): EmailReviewItemDto {
  const base = makeReviewItem({
    id: 502,
    subject: 'Tiêu đề bí mật ReviewCard',
    reading_hash: REVIEW_HASH_1,
    reading: {
      reference_no: 'REF-RC-902',
      equipment: {
        id: 101,
        serial_no: 'SN-RC-902',
        terminal_no: '00909902',
        equipment_type: 'I60XL',
        station: { id: 11, name: 'Trạm Kín ReviewCard' },
      },
      fault_start_time: '2026-12-27T10:15:00+07:00',
      fault_description: 'Mô tả lỗi kín ReviewCard',
      tower: 'RIGHT',
      tower_inferred: false,
      contact: {
        name: 'Liên Hệ Kín ReviewCard',
        phone: '0900000888',
        source: 'EMAIL',
      },
      lifecycle: 'TAO_MOI',
    },
    review: {
      version: 1,
      stale,
      correct: allCorrect(),
      note: null,
      reviewed_by: { id: 8, full_name: 'Người Kiểm Kín ReviewCard' },
      reviewed_at: '2026-12-27T12:30:00+07:00',
    },
  });
  return {
    ...base,
    email: {
      ...base.email,
      received_at: '2026-12-27T11:45:00+07:00',
    },
  };
}

function renderCard(overrides: Partial<ReviewCardProps> = {}) {
  const queryClient = createTestQueryClient();
  const session = reviewSession(['email.handle']);
  const SessionWrapper = session.createWrapper(queryClient);
  const view = nextReviewView();
  const item = overrides.item ?? makeRichItem(false);
  const baseProps: ReviewCardProps = {
    item,
    view,
    status: 'DONE',
    draft: {
      base_version: 1,
      reading_hash: item.reading_hash,
      correct: {
        reference_no: true,
        equipment: false,
        fault_start_time: true,
        fault_description: false,
        tower: true,
        contact: false,
        lifecycle: true,
      },
      note: 'Ghi chú giữ lại trên ReviewCard',
    },
    hasDraft: true,
    isSaving: false,
    problem: 'STALE_VERSION',
    missingFields: [],
    isSourceOpen: false,
    isReadingWithheld: false,
    cardRef: () => undefined,
    onToggleSource: () => undefined,
    onChangeField: () => undefined,
    onChangeNote: () => undefined,
    onMarkAllCorrect: () => undefined,
    onSave: () => undefined,
    onLoadLatest: () => undefined,
    ...overrides,
  };

  const wrap = (props: ReviewCardProps) => (
    <I18nextProvider i18n={i18n}>
      <MantineProvider theme={vpmTheme}>
        <SessionWrapper>
          <ReviewCard {...props} />
        </SessionWrapper>
      </MantineProvider>
    </I18nextProvider>
  );

  const result = render(wrap(baseProps));
  return {
    ...result,
    rerenderProps: (next: Partial<ReviewCardProps>) =>
      result.rerender(wrap({ ...baseProps, ...next })),
  };
}

describe('ReviewCard (M28, A4)', () => {
  afterEach(() => {
    capturedIsAllowedNow = undefined;
    sourcePanelRenderCount = 0;
    clearMailMarks();
  });

  it('M28/A4 (a): does not render EmailSourcePanel when both isSourceOpen and isReadingWithheld are true', () => {
    renderCard({ isSourceOpen: true, isReadingWithheld: true });
    expectSafe(
      screen.queryByTestId('mock-source-panel-502') === null && sourcePanelRenderCount === 0,
      'Khi isSourceOpen và isReadingWithheld cùng true thì không được dựng EmailSourcePanel',
    );
  });

  it('M28/A4 (b): captured isAllowedNow from initial render returns false once card rerenders with isReadingWithheld=true', () => {
    const { rerenderProps } = renderCard({ isSourceOpen: true, isReadingWithheld: false });
    expectSafe(
      screen.queryByTestId('mock-source-panel-502') !== null &&
        typeof capturedIsAllowedNow === 'function',
      'Khi chưa bị ẩn nội dung phải dựng EmailSourcePanel và truyền isAllowedNow',
    );
    const savedGuard = capturedIsAllowedNow!;
    expectSafe(savedGuard() === true, 'Trước khi ẩn nội dung, isAllowedNow phải trả true');

    rerenderProps({ isSourceOpen: true, isReadingWithheld: true });
    expectSafe(
      screen.queryByTestId('mock-source-panel-502') === null,
      'Sau khi isReadingWithheld chuyển true thì EmailSourcePanel phải bị tháo',
    );
    expectSafe(
      savedGuard() === false,
      'Hàm isAllowedNow đã giữ từ lần dựng trước phải trả false khi isReadingWithheld chuyển true',
    );
  });

  it('M28/A4 (c): withheld card hides subject, received_at, reviewer, stale notice, source button, and all 7 reading values while preserving all 7 draft choices and note', () => {
    const receivedTime = formatUserDateTime('2026-12-27T11:45:00+07:00', '—');
    const faultStartTime = formatUserDateTime('2026-12-27T10:15:00+07:00', '—');
    const reviewedTime = formatUserDateTime('2026-12-27T12:30:00+07:00', '—');

    // Check non-stale review (verifies reviewedBy & reviewed_at are hidden) AND stale review (verifies staleNotice is hidden).
    for (const stale of [false, true] as const) {
      const { rerenderProps, unmount } = renderCard({
        item: makeRichItem(stale),
        isSourceOpen: false,
        isReadingWithheld: false,
      });

      const card = screen.getByTestId('review-card-502');
      const sensitiveTexts = [
        'Tiêu đề bí mật ReviewCard',
        receivedTime,
        ...(stale
          ? ['Kết quả đọc đã đổi sau lần kiểm trước. Hãy chọn lại Đúng/Sai từ đầu.']
          : ['Người Kiểm Kín ReviewCard', reviewedTime]),
        'REF-RC-902',
        '00909902',
        'SN-RC-902',
        'Trạm Kín ReviewCard',
        faultStartTime,
        'Mô tả lỗi kín ReviewCard',
        'Phải',
        'Liên Hệ Kín ReviewCard',
        '0900000888',
        'Tạo ticket mới',
      ];

      // Positive control: every probe below matches the real wording while the card is NOT withheld.
      for (const shown of sensitiveTexts) {
        expectSafe(
          countText(shown, card) === 1,
          'Khi chưa ẩn nội dung, thẻ phải hiện đúng một lần từng chữ dùng để dò',
        );
      }
      expect(countText('Nội dung thư đã ẩn', card)).toBe(0);
      expectSafe(
        (within(card).queryByTestId('review-meta-502') !== null) === !stale &&
          within(card).queryByRole('button', { name: 'Xem thư gốc' }) !== null,
        'Khi chưa ẩn nội dung phải có nút xem thư gốc, và dòng người kiểm nếu bản kiểm còn đúng',
      );

      rerenderProps({
        item: makeRichItem(stale),
        isSourceOpen: false,
        isReadingWithheld: true,
      });

      expect(countText('Nội dung thư đã ẩn', card)).toBe(1);
      expect(
        countText(
          'Thư không còn trong danh sách bạn được xem, hoặc nội dung vừa đổi. Các lựa chọn của bạn vẫn giữ.',
          card,
        ),
      ).toBe(1);

      for (const forbidden of sensitiveTexts) {
        expectSafe(
          countText(forbidden, card) === 0,
          'Thẻ bị ẩn nội dung không được để lộ tiêu đề, giờ nhận, người kiểm, cảnh báo cũ hay giá trị bảy trường',
        );
      }

      expectSafe(
        within(card).queryByTestId('review-meta-502') === null,
        'Thẻ bị ẩn nội dung không được dựng dòng người kiểm',
      );
      expectSafe(
        within(card).queryByRole('button', { name: 'Xem thư gốc' }) === null &&
          within(card).queryByRole('button', { name: 'Ẩn thư gốc' }) === null,
        'Thẻ bị ẩn nội dung không được dựng nút xem thư gốc',
      );

      for (const field of TEST_FIELDS) {
        const box = within(card).getByTestId(`review-field-502-${field}`);
        expectSafe(countText('—', box) === 1, 'Cả bảy giá trị đọc phải thay bằng dấu gạch ngang');
      }

      // All 7 draft choices and note MUST be preserved!
      const expectedAnswers: Record<(typeof TEST_FIELDS)[number], boolean> = {
        reference_no: true,
        equipment: false,
        fault_start_time: true,
        fault_description: false,
        tower: true,
        contact: false,
        lifecycle: true,
      };
      for (const field of TEST_FIELDS) {
        const box = within(card).getByTestId(`review-field-502-${field}`);
        const yes = within(box).getByRole('radio', { name: 'Đúng' });
        const no = within(box).getByRole('radio', { name: 'Sai' });
        expectSafe(
          yes.getAttribute('aria-checked') === String(expectedAnswers[field]) &&
            no.getAttribute('aria-checked') === String(!expectedAnswers[field]),
          'Thẻ bị ẩn nội dung vẫn phải giữ đủ bảy lựa chọn của người kiểm',
        );
      }
      const noteEl = within(card).getByLabelText<HTMLTextAreaElement>('Ghi chú');
      expectSafe(
        noteEl.value === 'Ghi chú giữ lại trên ReviewCard',
        'Thẻ bị ẩn nội dung vẫn phải giữ nguyên ghi chú của người kiểm',
      );

      unmount();
    }
  });
});
