import type { ReviewField } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { makeReviewItem, REVIEW_HASH_1, REVIEW_HASH_2 } from '../../../test/helpers/email-reviews';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import {
  defaultReviewPeriod,
  formatReviewRate,
  isSameReviewDraft,
  reviewDraftFrom,
  toReviewInput,
  validateReviewPeriod,
} from './review-draft';

const ALL_NULL: Record<ReviewField, boolean | null> = {
  reference_no: null,
  equipment: null,
  fault_start_time: null,
  fault_description: null,
  tower: null,
  contact: null,
  lifecycle: null,
};

describe('review-draft helpers', () => {
  it('T05-02: toReviewInput reports exact missing fields, accepts complete answers, and normalizes empty note to null', () => {
    const item = makeReviewItem({ reading_hash: REVIEW_HASH_1 });
    const draft = reviewDraftFrom(item);
    draft.correct.reference_no = true;
    draft.correct.equipment = true;
    draft.correct.fault_start_time = true;
    draft.correct.fault_description = true;
    draft.correct.lifecycle = true;

    expectSafeEqual(
      toReviewInput(draft),
      { ok: false, missing: ['tower', 'contact'] },
      'Phải trả về đúng hai trường thiếu theo thứ tự',
    );

    draft.correct.tower = false;
    draft.correct.contact = true;
    draft.note = '   ';
    expectSafeEqual(
      toReviewInput(draft),
      {
        ok: true,
        input: {
          base_version: 0,
          reading_hash: REVIEW_HASH_1,
          correct: {
            reference_no: true,
            equipment: true,
            fault_start_time: true,
            fault_description: true,
            tower: false,
            contact: true,
            lifecycle: true,
          },
          note: null,
        },
      },
      'Đủ bảy trường và ghi chú rỗng phải ra đúng thân PUT với note null',
    );

    draft.note = '  Ghi chú kiểm  ';
    const withNote = toReviewInput(draft);
    expectSafeEqual(
      withNote,
      {
        ok: true,
        input: {
          base_version: 0,
          reading_hash: REVIEW_HASH_1,
          correct: {
            reference_no: true,
            equipment: true,
            fault_start_time: true,
            fault_description: true,
            tower: false,
            contact: true,
            lifecycle: true,
          },
          note: 'Ghi chú kiểm',
        },
      },
      'Ghi chú có chữ phải được cắt khoảng trắng đầu cuối',
    );
  });

  it('T05-03: formatReviewRate rounds down to one decimal from exact counts in vi and en', () => {
    expect(formatReviewRate('vi', { correct: 97, wrong: 3 })).toBe('97,0%');
    expect(formatReviewRate('vi', { correct: 96969, wrong: 3031 })).toBe('96,9%');
    expect(formatReviewRate('vi', { correct: 29, wrong: 71 })).toBe('29,0%');
    expect(formatReviewRate('vi', { correct: 1, wrong: 0 })).toBe('100,0%');
    expect(formatReviewRate('vi', { correct: 0, wrong: 1 })).toBe('0,0%');
    expect(formatReviewRate('vi', { correct: 0, wrong: 0 })).toBe('–');
    expect(formatReviewRate('en', { correct: 96969, wrong: 3031 })).toBe('96.9%');
    expect(formatReviewRate('en', { correct: 0, wrong: 0 })).toBe('–');
  });

  it('T05-17: reviewDraftFrom sets base_version 0, 2, 3 for unreviewed, DONE, and STALE items', () => {
    const unreviewed = makeReviewItem({ reading_hash: REVIEW_HASH_1, review: null });
    expectSafeEqual(
      reviewDraftFrom(unreviewed),
      {
        correct: ALL_NULL,
        note: '',
        reading_hash: REVIEW_HASH_1,
        base_version: 0,
      },
      'Thư chưa kiểm phải có base_version 0 và bảy trường null',
    );

    const doneAnswers: Record<ReviewField, boolean> = {
      reference_no: true,
      equipment: true,
      fault_start_time: true,
      fault_description: true,
      tower: true,
      contact: true,
      lifecycle: false,
    };
    const done = makeReviewItem({
      reading_hash: REVIEW_HASH_1,
      review: {
        version: 2,
        stale: false,
        correct: doneAnswers,
        note: 'Ghi chú cũ',
        reviewed_by: { id: 5, full_name: 'Điều Phối' },
        reviewed_at: '2026-12-28T10:00:00+07:00',
      },
    });
    expectSafeEqual(
      reviewDraftFrom(done),
      {
        correct: doneAnswers,
        note: 'Ghi chú cũ',
        reading_hash: REVIEW_HASH_1,
        base_version: 2,
      },
      'Thư DONE bản 2 phải mở sẵn bảy đáp án cũ, ghi chú cũ và base_version 2',
    );

    const stale = makeReviewItem({
      reading_hash: REVIEW_HASH_2,
      review: {
        version: 3,
        stale: true,
        correct: {
          reference_no: true,
          equipment: true,
          fault_start_time: true,
          fault_description: true,
          tower: false,
          contact: true,
          lifecycle: true,
        },
        note: 'Ghi chú cũ trước khi đọc lại',
        reviewed_by: { id: 5, full_name: 'Điều Phối' },
        reviewed_at: '2026-12-28T10:00:00+07:00',
      },
    });
    expectSafeEqual(
      reviewDraftFrom(stale),
      {
        correct: ALL_NULL,
        note: '',
        reading_hash: REVIEW_HASH_2,
        base_version: 3,
      },
      'Thư STALE bản 3 phải có base_version 3 và bảy trường null',
    );

    const edited = { ...reviewDraftFrom(done), note: 'Khác' };
    expect(isSameReviewDraft(reviewDraftFrom(done), reviewDraftFrom(done))).toBe(true);
    expect(isSameReviewDraft(edited, reviewDraftFrom(done))).toBe(false);
  });

  it('defaultReviewPeriod uses Vietnam (+07:00) calendar days and validateReviewPeriod checks schema rules', () => {
    // 2026-12-09T17:30:00Z is 2026-12-10 00:30 +07:00
    expect(defaultReviewPeriod(new Date('2026-12-09T17:30:00Z'))).toEqual({
      from: '2026-12-04',
      to: '2026-12-10',
    });

    expect(validateReviewPeriod('CRS', '2026-12-01', '2026-12-09')).toEqual({
      ok: true,
      from: '2026-12-01',
      to: '2026-12-09',
    });
    expect(validateReviewPeriod('CRS', '', '2026-12-09')).toEqual({
      ok: false,
      fromError: 'dateRequired',
      toError: null,
    });
    expect(validateReviewPeriod('CRS', '2026-12-10', '2026-12-09')).toEqual({
      ok: false,
      fromError: null,
      toError: 'invalidRange',
    });
    expect(validateReviewPeriod('CRS', '2025-01-01', '2026-12-09')).toEqual({
      ok: false,
      fromError: null,
      toError: 'rangeTooLarge',
    });
  });
});
