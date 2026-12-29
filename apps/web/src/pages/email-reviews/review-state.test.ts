import type { EmailReviewItemDto, ReviewField } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  apiError,
  makeReviewItem,
  REVIEW_HASH_1,
  REVIEW_HASH_2,
  REVIEW_HASH_3,
} from '../../../test/helpers/email-reviews';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import { reviewDraftFrom } from './review-draft';
import {
  createInitialReviewState,
  reviewReducer,
  visibleReviewCards,
  type ReviewEntry,
  type ReviewEvent,
  type ReviewProblem,
  type ReviewState,
  type SaveOutcome,
} from './review-state';

const OWNER = '5:1';
const VIEW = 1;

function fullCorrect(
  overrides: Partial<Record<ReviewField, boolean>> = {},
): Record<ReviewField, boolean> {
  return {
    reference_no: true,
    equipment: true,
    fault_start_time: true,
    fault_description: true,
    tower: true,
    contact: true,
    lifecycle: true,
    ...overrides,
  };
}

function makeDraftFor(
  item: EmailReviewItemDto,
  overrides: { correct?: Partial<Record<ReviewField, boolean>>; note?: string } = {},
) {
  const base = reviewDraftFrom(item);
  return {
    ...base,
    correct: fullCorrect(overrides.correct ?? { tower: false }),
    note: overrides.note ?? base.note,
  };
}

function makeReviewedItem(
  item: EmailReviewItemDto,
  version: number,
  overrides: {
    stale?: boolean;
    reading_hash?: string;
    tower?: boolean;
    note?: string | null;
  } = {},
): EmailReviewItemDto {
  return {
    ...item,
    reading_hash: overrides.reading_hash ?? item.reading_hash,
    review: {
      version,
      stale: overrides.stale ?? false,
      correct: fullCorrect({ tower: overrides.tower ?? true }),
      note: overrides.note ?? null,
      reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
      reviewed_at: '2026-12-29T10:00:00+07:00',
    },
  };
}

function initState(): ReviewState {
  return createInitialReviewState(OWNER, VIEW, new Date('2026-12-29T10:00:00+07:00'));
}

function expectEntrySnapshot(
  entry: ReviewEntry | undefined,
  expected: {
    seq: number;
    correct: Record<ReviewField, boolean | null>;
    note: string;
    base_version: number;
    reading_hash: string;
    problem: ReviewProblem;
    hasPending?: boolean;
  },
): void {
  expectSafe(entry !== undefined, 'Nháp phải tồn tại');
  const e = entry!;
  expectSafe(e.seq === expected.seq, 'seq nháp phải khớp');
  expectSafeEqual(e.draft.correct, expected.correct, 'Đủ 7 lựa chọn phải khớp');
  expectSafe(e.draft.note === expected.note, 'Ghi chú nháp phải khớp');
  expectSafe(e.draft.base_version === expected.base_version, 'base_version nháp phải khớp');
  expectSafe(e.draft.reading_hash === expected.reading_hash, 'reading_hash nháp phải khớp');
  expectSafe(e.item.reading_hash === expected.reading_hash, 'reading_hash bản chụp phải khớp');
  if (expected.problem === null || expected.problem === 'STALE_VERSION') {
    expectSafe(e.problem === expected.problem, 'Trạng thái lỗi trên thẻ phải khớp');
  } else if ('error' in expected.problem) {
    expectSafe(
      e.problem !== null &&
        e.problem !== 'STALE_VERSION' &&
        'error' in e.problem &&
        e.problem.error === expected.problem.error,
      'Lỗi trên thẻ phải khớp đúng đối tượng lỗi',
    );
  } else {
    expectSafeEqual(e.problem, expected.problem, 'Danh sách trường thiếu phải khớp');
  }
  if (expected.hasPending !== undefined) {
    expectSafe((e.pending !== null) === expected.hasPending, 'Trạng thái pending phải khớp');
  }
}

describe('reviewReducer (pure state machine)', () => {
  it('T05-24 (4x4 matrix): GET during save x PUT finish preserves full draft snapshots (7 fields, note, base_version, hash, problem) and never leaves invisible draft', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    const draftACorrect = fullCorrect({ tower: false, fault_description: false });
    const draftANote = 'Nháp A chi tiết';
    const draftBCorrect = fullCorrect({ contact: false, lifecycle: false });
    const draftBNote = 'Nháp B giữ nguyên';

    const pendingCases: Array<{
      name: 'missing' | 'hashChanged' | 'versionChanged' | 'unchanged';
      reloadItems: EmailReviewItemDto[];
    }> = [
      { name: 'missing', reloadItems: [itemB] },
      {
        name: 'hashChanged',
        reloadItems: [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_3 }), itemB],
      },
      {
        name: 'versionChanged',
        reloadItems: [makeReviewedItem(itemA, 1, { reading_hash: REVIEW_HASH_1 }), itemB],
      },
      {
        name: 'unchanged',
        reloadItems: [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }), itemB],
      },
    ];

    const outcomeCases: Array<{
      name: 'network' | '429' | 'staleVersion' | 'succeeded';
      outcome: SaveOutcome;
    }> = [
      { name: 'network', outcome: { kind: 'failed', error: new TypeError('Failed to fetch') } },
      { name: '429', outcome: { kind: 'failed', error: apiError(429, 'RATE_LIMITED') } },
      { name: 'staleVersion', outcome: { kind: 'staleVersion' } },
      {
        name: 'succeeded',
        outcome: { kind: 'succeeded', item: makeReviewedItem(itemA, 1), focus: null },
      },
    ];

    for (const pCase of pendingCases) {
      for (const oCase of outcomeCases) {
        let state = initState();
        // Edit both A and B with distinct 7-field answers and notes.
        state = reviewReducer(state, {
          type: 'edited',
          readSeq: state.readSeq,
          item: itemA,
          draft: makeDraftFor(itemA, { correct: draftACorrect, note: draftANote }),
        });
        const seqA = state.entries[501]!.seq;
        state = reviewReducer(state, {
          type: 'edited',
          readSeq: state.readSeq,
          item: itemB,
          draft: makeDraftFor(itemB, { correct: draftBCorrect, note: draftBNote }),
        });
        const seqB = state.entries[502]!.seq;

        // Start saving A.
        state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seqA });

        // Background GET arrives while A is saving.
        state = reviewReducer(state, {
          type: 'listLoaded',
          ownerKey: OWNER,
          view: VIEW,
          items: pCase.reloadItems,
        });

        // While A is saving: A is ALWAYS visible with its snapshot H1, and both A & B keep full drafts!
        const duringCards = visibleReviewCards(state, pCase.reloadItems);
        const cardADuring = duringCards.find((c) => c.email.id === 501);
        expectSafe(
          cardADuring !== undefined && cardADuring.reading_hash === REVIEW_HASH_1,
          'Trong lúc lưu, thẻ A phải hiện đúng bản chụp H1',
        );
        expectEntrySnapshot(state.entries[501], {
          seq: seqA,
          correct: draftACorrect,
          note: draftANote,
          base_version: 0,
          reading_hash: REVIEW_HASH_1,
          problem: null,
          hasPending: true,
        });
        expectEntrySnapshot(state.entries[502], {
          seq: seqB,
          correct: draftBCorrect,
          note: draftBNote,
          base_version: 0,
          reading_hash: REVIEW_HASH_2,
          problem: null,
          hasPending: false,
        });

        // Now PUT A finishes.
        state = reviewReducer(state, {
          type: 'saveFinished',
          ownerKey: OWNER,
          view: VIEW,
          id: 501,
          seq: seqA,
          outcome: oCase.outcome,
        });

        expectSafe(state.saving[501] === undefined, 'Sau khi lưu xong phải nhả cờ saving[A]');
        expectEntrySnapshot(state.entries[502], {
          seq: seqB,
          correct: draftBCorrect,
          note: draftBNote,
          base_version: 0,
          reading_hash: REVIEW_HASH_2,
          problem: null,
          hasPending: false,
        });

        const afterCards = visibleReviewCards(state, pCase.reloadItems);
        const cardAAfter = afterCards.find((c) => c.email.id === 501);
        const entryAAfter = state.entries[501];

        // Invariant 1: no invisible orphan draft!
        if (entryAAfter !== undefined) {
          expectSafe(cardAAfter !== undefined, 'Không được tồn tại nháp vô hình cho A');
          // Invariant 2: displayed card and draft ALWAYS share the same reading_hash!
          expectSafe(
            cardAAfter!.reading_hash === entryAAfter.draft.reading_hash,
            'Bản đang nhìn và đáp án phải luôn cùng reading_hash',
          );
        }

        if (oCase.name === 'succeeded') {
          expectSafe(entryAAfter === undefined, 'Khi lưu thành công, nháp A phải được xóa');
          expectSafeEqual(
            state.saved[501],
            { version: 1, item: null },
            'Trên TODO chỉ lưu số phiên bản, không giữ DTO',
          );
        } else if (oCase.name === 'staleVersion') {
          expectEntrySnapshot(entryAAfter, {
            seq: seqA,
            correct: draftACorrect,
            note: draftANote,
            base_version: 0,
            reading_hash: REVIEW_HASH_1,
            problem: 'STALE_VERSION',
            hasPending: false,
          });
          expectSafe(
            cardAAfter?.reading_hash === REVIEW_HASH_1,
            'STALE_VERSION phải ghim bản chụp H1',
          );
        } else {
          // network or 429
          if (pCase.name === 'missing') {
            expectSafe(entryAAfter === undefined, 'Khi thiếu thư và lỗi ghi, nháp A phải bị bỏ');
            expectSafeEqual(
              state.notice,
              { kind: 'removedFromPage' },
              'Chỉ hiện câu báo removedFromPage của reconcile',
            );
          } else if (pCase.name === 'hashChanged') {
            expectSafe(entryAAfter === undefined, 'Khi đổi hash và lỗi ghi, nháp A phải bị bỏ');
            expectSafeEqual(
              state.notice,
              { kind: 'readingChanged' },
              'Chỉ hiện câu báo readingChanged của reconcile',
            );
            expectSafe(
              cardAAfter?.reading_hash === REVIEW_HASH_3,
              'Thẻ A phải chuyển sang bản H3 sạch sau đổi hash',
            );
          } else if (pCase.name === 'versionChanged') {
            expectEntrySnapshot(entryAAfter, {
              seq: seqA,
              correct: draftACorrect,
              note: draftANote,
              base_version: 0,
              reading_hash: REVIEW_HASH_1,
              problem: 'STALE_VERSION',
              hasPending: false,
            });
            expectSafe(
              cardAAfter?.reading_hash === REVIEW_HASH_1,
              'Phải giữ bản chụp H1 khi xung đột version',
            );
          } else {
            const failedError = oCase.outcome.kind === 'failed' ? oCase.outcome.error : undefined;
            expectEntrySnapshot(entryAAfter, {
              seq: seqA,
              correct: draftACorrect,
              note: draftANote,
              base_version: 0,
              reading_hash: REVIEW_HASH_1,
              problem: { error: failedError },
              hasPending: false,
            });
          }
        }
      }
    }
  });

  it('T05-19 (reducer): saved[id] protects DONE v2 against stale v1 listLoaded and is explicitly deleted once server catches up', () => {
    const baseA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const v1 = makeReviewedItem(baseA, 1, { tower: true, note: 'Bản 1' });
    const v2 = makeReviewedItem(baseA, 2, { tower: false, note: 'Bản 2' });
    const v3 = makeReviewedItem(baseA, 3, { tower: false, note: 'Bản 3' });

    let state = initState();
    state = reviewReducer(state, {
      type: 'intentRequested',
      intent: { kind: 'status', status: 'DONE' },
    });
    state = reviewReducer(state, {
      type: 'edited',
      readSeq: state.readSeq,
      item: v1,
      draft: makeDraftFor(v1, { correct: { tower: false }, note: 'Bản 2' }),
    });
    const seq = state.entries[501]!.seq;
    state = reviewReducer(state, { type: 'saveStarted', id: 501, seq });
    state = reviewReducer(state, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 501,
      seq,
      outcome: { kind: 'succeeded', item: v2, focus: null },
    });

    expectSafe(
      state.saved[501]?.version === 2 && state.saved[501]?.item?.review?.version === 2,
      'Sau khi lưu trên DONE phải giữ saved[501] ở v2',
    );

    // Stale GET returning v1 keeps saved[501] intact.
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [v1],
    });
    expectSafe(
      state.saved[501]?.version === 2 && state.saved[501]?.item?.review?.version === 2,
      'GET chậm trả v1 không được xóa saved[501]',
    );
    expectSafe(
      visibleReviewCards(state, [v1])[0]?.review?.version === 2,
      'visibleReviewCards phải giữ v2 thay vì v1 cũ',
    );

    // Fresh GET returning v3 (>= 2) MUST delete state.saved[501] directly!
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [v3],
    });
    expectSafe(
      state.saved[501] === undefined,
      'Khi máy chủ bắt kịp phiên bản >= saved.version thì state.saved[501] phải bị xóa hẳn',
    );
  });

  it('T05-23a/b: hidden hides 404/422 immediately regardless of list reference, handles interleaved 404s, discarded draft, and clears on listLoaded', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
    const itemC = makeReviewItem({ id: 503, reading_hash: REVIEW_HASH_3 });

    let state = initState();
    state = reviewReducer(state, {
      type: 'edited',
      readSeq: state.readSeq,
      item: itemA,
      draft: makeDraftFor(itemA),
    });
    state = reviewReducer(state, {
      type: 'edited',
      readSeq: state.readSeq,
      item: itemB,
      draft: makeDraftFor(itemB),
    });
    const seqA = state.entries[501]!.seq;
    const seqB = state.entries[502]!.seq;
    state = reviewReducer(state, { type: 'sourceToggled', id: 501 });
    state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seqA });
    state = reviewReducer(state, { type: 'saveStarted', id: 502, seq: seqB });

    // Even if A was discarded before 404 arrives -> hidden[A] MUST still be set, with NO notice!
    state = reviewReducer(state, { type: 'draftsDiscarded' });
    state = reviewReducer(state, { type: 'mailGone', id: 501 });
    state = reviewReducer(state, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 501,
      seq: seqA,
      outcome: { kind: 'gone', error: apiError(404, 'NOT_FOUND') },
    });
    expectSafe(state.hidden[501] === true, 'Đã bỏ nháp trước khi 404 vẫn phải ẩn A');
    expectSafe(state.openSource[501] === undefined, '404 phải đóng thư gốc của A');
    expectSafe(state.notice === null, 'Đã bỏ nháp trước khi 404 thì không hiện câu báo');

    // Second interleaved 404 on B -> BOTH A and B are hidden!
    state = reviewReducer(state, { type: 'mailGone', id: 502 });
    state = reviewReducer(state, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 502,
      seq: seqB,
      outcome: { kind: 'gone', error: apiError(404, 'NOT_FOUND') },
    });
    expectSafe(
      state.hidden[501] === true && state.hidden[502] === true,
      'Hai PUT 404 xen kẽ phải ẩn cả hai',
    );

    const visibleBeforeReload = visibleReviewCards(state, [itemA, itemB, itemC]);
    expectExactIdSet(
      visibleBeforeReload.map((c) => c.email.id),
      [503],
      'Chỉ còn thư C trước khi lượt đọc mới về',
    );

    // Fresh listLoaded clears hidden, so if server still returns A it reappears.
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemA, itemC],
    });
    expectSafe(Object.keys(state.hidden).length === 0, 'listLoaded mới phải xóa hidden');
    expectExactIdSet(
      visibleReviewCards(state, [itemA, itemC]).map((c) => c.email.id),
      [501, 503],
      'GET mới còn A thì A phải hiện lại',
    );
  });

  it('T05-25: closing modal automatically when last draft disappears restores dateDraft, but invalid typed dates without intent stay', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });

    // Path 1: last draft disappears because PUT succeeded.
    let s1 = initState();
    const initialFrom = s1.applied.from;
    const initialTo = s1.applied.to;
    s1 = reviewReducer(s1, {
      type: 'edited',
      readSeq: s1.readSeq,
      item: itemA,
      draft: makeDraftFor(itemA),
    });
    const seq1 = s1.entries[501]!.seq;
    s1 = reviewReducer(s1, { type: 'saveStarted', id: 501, seq: seq1 });
    s1 = reviewReducer(s1, { type: 'dateTyped', from: '2026-12-01', to: '2026-12-10' });
    s1 = reviewReducer(s1, {
      type: 'intentRequested',
      intent: { kind: 'dates', from: '2026-12-01', to: '2026-12-10' },
    });
    expectSafe(s1.intent !== null, 'Phải đang mở hộp hỏi đổi ngày');

    s1 = reviewReducer(s1, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 501,
      seq: seq1,
      outcome: { kind: 'succeeded', item: makeReviewedItem(itemA, 1), focus: null },
    });
    expectSafe(s1.intent === null, 'Nháp cuối mất do PUT xong phải đóng hộp hỏi');
    expectSafeEqual(
      s1.dateDraft,
      { from: initialFrom, to: initialTo },
      'Ngày trên màn phải quay về đúng applied khi hộp tự đóng do PUT xong',
    );

    // Path 2: last draft disappears because background listLoaded removed it.
    let s2 = initState();
    s2 = reviewReducer(s2, {
      type: 'edited',
      readSeq: s2.readSeq,
      item: itemA,
      draft: makeDraftFor(itemA),
    });
    s2 = reviewReducer(s2, { type: 'dateTyped', from: '2026-12-01', to: '2026-12-10' });
    s2 = reviewReducer(s2, {
      type: 'intentRequested',
      intent: { kind: 'dates', from: '2026-12-01', to: '2026-12-10' },
    });
    s2 = reviewReducer(s2, { type: 'listLoaded', ownerKey: OWNER, view: VIEW, items: [] });
    expectSafe(s2.intent === null, 'Nháp cuối mất do tải nền phải đóng hộp hỏi');
    expectSafeEqual(
      s2.dateDraft,
      { from: initialFrom, to: initialTo },
      'Ngày trên màn phải quay về đúng applied khi hộp tự đóng do tải nền',
    );

    // Path 3: invalid date typed with NO intent -> must NOT reset dateDraft when draft disappears.
    let s3 = initState();
    s3 = reviewReducer(s3, {
      type: 'edited',
      readSeq: s3.readSeq,
      item: itemA,
      draft: makeDraftFor(itemA),
    });
    s3 = reviewReducer(s3, { type: 'dateTyped', from: '2026-12-30', to: '2026-12-20' });
    expectSafe(s3.intent === null, 'Ngày sai không được mở intent');
    s3 = reviewReducer(s3, { type: 'listLoaded', ownerKey: OWNER, view: VIEW, items: [] });
    expectSafeEqual(
      s3.dateDraft,
      { from: '2026-12-30', to: '2026-12-20' },
      'Ngày gõ sai không có hộp hỏi thì không được bị đặt lại',
    );
  });

  it('T05-27: saving 3 emails on TODO stores only version numbers (no DTO); DONE keeps DTO until applied changes', () => {
    let state = initState();
    for (const id of [501, 502, 503]) {
      const item = makeReviewItem({ id, reading_hash: REVIEW_HASH_1 });
      state = reviewReducer(state, {
        type: 'edited',
        readSeq: state.readSeq,
        item,
        draft: makeDraftFor(item),
      });
      const seq = state.entries[id]!.seq;
      state = reviewReducer(state, { type: 'saveStarted', id, seq });
      state = reviewReducer(state, {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id,
        seq,
        outcome: { kind: 'succeeded', item: makeReviewedItem(item, 1), focus: null },
      });
    }

    expectSafeEqual(
      state.saved,
      {
        501: { version: 1, item: null },
        502: { version: 1, item: null },
        503: { version: 1, item: null },
      },
      'Lưu 3 thư ở TODO thì saved chỉ giữ số phiên bản, không giữ DTO',
    );

    // Switch to DONE -> save 501 (v1 -> v2) keeps DTO; changing page/tab clears item back to null.
    state = reviewReducer(state, {
      type: 'intentRequested',
      intent: { kind: 'status', status: 'DONE' },
    });
    const doneV1 = makeReviewedItem(makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }), 1);
    const doneV2 = makeReviewedItem(makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }), 2, {
      tower: false,
    });
    state = reviewReducer(state, {
      type: 'edited',
      readSeq: state.readSeq,
      item: doneV1,
      draft: makeDraftFor(doneV1, { correct: { tower: false } }),
    });
    const seqDone = state.entries[501]!.seq;
    state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seqDone });
    state = reviewReducer(state, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 501,
      seq: seqDone,
      outcome: { kind: 'succeeded', item: doneV2, focus: null },
    });
    expectSafe(
      state.saved[501]?.version === 2 && state.saved[501]?.item?.review?.version === 2,
      'Lưu trên thẻ DONE phải giữ DTO để chống GET cũ ghi đè',
    );

    state = reviewReducer(state, { type: 'pageClamped', page: 2 });
    expectSafe(
      state.saved[501]?.version === 2 && state.saved[501]?.item === null,
      'Đổi applied phải đặt mọi saved.item về null',
    );
  });

  it('T05-28: after discarding draft A, late PUT A outcomes do not affect draft B or a newer draft on the SAME id with different seq, while 403 wipes all', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    const lateOutcomes: SaveOutcome[] = [
      { kind: 'succeeded', item: makeReviewedItem(itemA, 1), focus: { kind: 'card', id: 999 } },
      { kind: 'staleVersion' },
      { kind: 'readingChanged', error: apiError(409, 'EMAIL_READING_CHANGED') },
      { kind: 'gone', error: apiError(404, 'NOT_FOUND') },
      { kind: 'failed', error: apiError(429, 'RATE_LIMITED') },
    ];

    for (const outcome of lateOutcomes) {
      let state = initState();
      state = reviewReducer(state, {
        type: 'edited',
        readSeq: state.readSeq,
        item: itemA,
        draft: makeDraftFor(itemA),
      });
      const seqA = state.entries[501]!.seq;
      state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seqA });

      // Discard A and change filter (status -> STALE), then create draft B.
      state = reviewReducer(state, {
        type: 'intentRequested',
        intent: { kind: 'status', status: 'STALE' },
      });
      state = reviewReducer(state, { type: 'intentConfirmed' });
      state = reviewReducer(state, {
        type: 'edited',
        readSeq: state.readSeq,
        item: itemB,
        draft: makeDraftFor(itemB),
      });
      const seqB = state.entries[502]!.seq;

      // Late PUT A returns -> B, focus, notice must be untouched!
      state = reviewReducer(state, {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id: 501,
        seq: seqA,
        outcome,
      });

      expectSafe(state.saving[501] === undefined, 'Phải gỡ saving[A] sau PUT muộn');
      expectSafe(state.entries[502]?.seq === seqB, 'Nháp B phải còn nguyên sau PUT muộn');
      expectSafe(state.focus === null, 'PUT muộn không được đổi tiêu điểm');
      expectSafe(state.notice === null, 'PUT muộn không được hiện câu báo');
    }

    // Same id (501), DIFFERENT seq: late saveFinished(seq1) must NOT touch the new draft (seq2) or saving[501]=seq2!
    const sameIdOutcomes: SaveOutcome[] = [
      { kind: 'succeeded', item: makeReviewedItem(itemA, 1), focus: { kind: 'card', id: 999 } },
      { kind: 'staleVersion' },
      { kind: 'readingChanged', error: apiError(409, 'EMAIL_READING_CHANGED') },
      { kind: 'failed', error: apiError(429, 'RATE_LIMITED') },
      { kind: 'dropped' },
    ];
    const newCorrect = fullCorrect({ contact: false });
    const newNote = 'Nháp mới cùng id';

    for (const outcome of sameIdOutcomes) {
      let state = initState();
      state = reviewReducer(state, {
        type: 'edited',
        readSeq: state.readSeq,
        item: itemA,
        draft: makeDraftFor(itemA, { correct: { tower: false }, note: 'Nháp cũ' }),
      });
      const seq1 = state.entries[501]!.seq;
      state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seq1 });

      // Discard old draft, then re-edit the SAME email 501 -> new seq2!
      state = reviewReducer(state, { type: 'draftsDiscarded' });
      // Clear saving so we can simulate a brand-new edit on the same id with a new seq (e.g. after discard/reopen).
      state = { ...state, saving: {} };
      state = reviewReducer(state, {
        type: 'edited',
        readSeq: state.readSeq,
        item: itemA,
        draft: makeDraftFor(itemA, { correct: newCorrect, note: newNote }),
      });
      const seq2 = state.entries[501]!.seq;
      expectSafe(seq2 !== seq1, 'Nháp mới cùng id phải có seq khác nháp cũ');
      state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seq2 });

      // Late saveFinished for old seq1 arrives!
      state = reviewReducer(state, {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id: 501,
        seq: seq1,
        outcome,
      });

      expectSafe(
        state.saving[501] === seq2,
        'saveFinished của seq cũ không được xóa saving của seq mới',
      );
      expectEntrySnapshot(state.entries[501], {
        seq: seq2,
        correct: newCorrect,
        note: newNote,
        base_version: 0,
        reading_hash: REVIEW_HASH_1,
        problem: null,
        hasPending: false,
      });
      expectSafe(state.focus === null, 'saveFinished của seq cũ không được đổi tiêu điểm');
      expectSafe(state.notice === null, 'saveFinished của seq cũ không được đặt thông báo');
    }

    // Now denied arrives regardless of seq -> wipes everything including B!
    let deniedState = initState();
    deniedState = reviewReducer(deniedState, {
      type: 'edited',
      readSeq: deniedState.readSeq,
      item: itemB,
      draft: makeDraftFor(itemB),
    });
    deniedState = reviewReducer(deniedState, { type: 'sourceToggled', id: 502 });
    deniedState = reviewReducer(deniedState, {
      type: 'denied',
      error: apiError(403, 'FORBIDDEN'),
    });
    expectSafe(deniedState.denied !== null, '403 phải vào trạng thái denied');
    expectSafe(Object.keys(deniedState.entries).length === 0, '403 phải xóa sạch nháp B');
    expectSafe(Object.keys(deniedState.openSource).length === 0, '403 phải đóng mọi thư gốc');
    expectSafe(Object.keys(deniedState.saved).length === 0, '403 phải xóa sạch saved');
    expectSafe(Object.keys(deniedState.saving).length === 0, '403 phải xóa sạch saving');

    const retried = reviewReducer(deniedState, { type: 'deniedRetry', view: VIEW + 1 });
    expectSafe(
      retried.denied === null && retried.view === VIEW + 1,
      'deniedRetry phải đổi view và xóa denied',
    );
  });

  it('T05-29a (reducer): at DONE, PUT A 403 followed by PUT B 200 before unmount leaves saved empty and no DTO after Retry', () => {
    const itemA = makeReviewedItem(makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }), 1);
    const itemB = makeReviewedItem(makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }), 1);
    const savedB = makeReviewedItem(itemB, 2, { tower: false, note: 'B v2 kín' });

    let state = initState();
    state = reviewReducer(state, {
      type: 'intentRequested',
      intent: { kind: 'status', status: 'DONE' },
    });
    state = reviewReducer(state, {
      type: 'edited',
      readSeq: state.readSeq,
      item: itemA,
      draft: makeDraftFor(itemA, { correct: { tower: false } }),
    });
    state = reviewReducer(state, {
      type: 'edited',
      readSeq: state.readSeq,
      item: itemB,
      draft: makeDraftFor(itemB, { correct: { tower: false }, note: 'B v2 kín' }),
    });
    const seqA = state.entries[501]!.seq;
    const seqB = state.entries[502]!.seq;
    state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seqA });
    state = reviewReducer(state, { type: 'saveStarted', id: 502, seq: seqB });

    // A returns 403 -> denied!
    state = reviewReducer(state, { type: 'denied', error: apiError(403, 'FORBIDDEN') });
    expectSafe(state.denied !== null, 'A 403 phải đưa reducer vào trạng thái denied');

    // B returns 200 with SAME view before React unmounts!
    const afterLateB = reviewReducer(state, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 502,
      seq: seqB,
      outcome: { kind: 'succeeded', item: savedB, focus: null },
    });
    expectSafe(afterLateB === state, 'saveFinished khi đang denied phải trả cùng tham chiếu state');
    expectSafe(Object.keys(afterLateB.saved).length === 0, 'saved phải rỗng hoàn toàn sau 403');
    expectSafe(Object.keys(afterLateB.entries).length === 0, 'entries phải rỗng hoàn toàn sau 403');

    // After Retry (before new list arrives), NO B DTO exists in state or visible cards!
    const retried = reviewReducer(afterLateB, { type: 'deniedRetry', view: VIEW + 1 });
    expectSafe(Object.keys(retried.saved).length === 0, 'Sau Thử lại, saved vẫn phải rỗng');
    expectSafe(
      visibleReviewCards(retried, []).length === 0,
      'Trước khi danh sách mới về không được thấy B',
    );
  });

  it('T05-29b: every ReviewEvent other than ownerChanged, denied, deniedRetry returns exact same state reference while denied', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    let state = initState();
    state = reviewReducer(state, { type: 'denied', error: apiError(403, 'FORBIDDEN') });

    const blockedEvents: ReviewEvent[] = [
      { type: 'listLoaded', ownerKey: OWNER, view: VIEW, items: [itemA] },
      { type: 'edited', readSeq: state.readSeq, item: itemA, draft: makeDraftFor(itemA) },
      { type: 'saveBlocked', id: 501, missing: ['tower'] },
      { type: 'saveStarted', id: 501, seq: 1 },
      {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id: 501,
        seq: 1,
        outcome: { kind: 'succeeded', item: makeReviewedItem(itemA, 1), focus: null },
      },
      { type: 'loadLatest', id: 501 },
      { type: 'intentRequested', intent: { kind: 'status', status: 'DONE' } },
      { type: 'intentCancelled' },
      { type: 'intentConfirmed' },
      { type: 'draftsDiscarded' },
      { type: 'dateTyped', from: '2026-12-01', to: '2026-12-10' },
      { type: 'pageClamped', page: 2 },
      { type: 'sourceToggled', id: 501 },
      { type: 'noticeClosed' },
      { type: 'focusDone' },
      { type: 'sessionNotReady' },
      { type: 'mailGone', id: 501 },
    ];

    for (const event of blockedEvents) {
      const next = reviewReducer(state, event);
      expectSafe(
        next === state,
        'Khi đang denied, mọi sự kiện khác ownerChanged/denied/deniedRetry phải trả nguyên tham chiếu state',
      );
    }
  });

  it('T05-34: readSeq rejects stale edited events after listLoaded (hash change or removal), accepts consecutive edits with current readSeq, and bumps monotonically across resets', () => {
    const itemH1 = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemH2 = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_2 });

    // Case 1: draft on H1 -> listLoaded H2 -> stale edited with old readSeq is ignored!
    let s1 = initState();
    const r0 = s1.readSeq;
    s1 = reviewReducer(s1, {
      type: 'edited',
      readSeq: r0,
      item: itemH1,
      draft: makeDraftFor(itemH1, { correct: { tower: false }, note: 'H1' }),
    });
    expectSafe(s1.entries[501]?.draft.reading_hash === REVIEW_HASH_1, 'Phải có nháp H1 ban đầu');

    s1 = reviewReducer(s1, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemH2],
    });
    expectSafe(s1.readSeq === r0 + 1, 'listLoaded được nhận phải tăng readSeq thêm 1');
    expectSafe(s1.entries[501] === undefined, 'listLoaded H2 phải bỏ nháp H1');

    const afterStaleEditH1 = reviewReducer(s1, {
      type: 'edited',
      readSeq: r0,
      item: itemH1,
      draft: makeDraftFor(itemH1, { correct: { contact: false }, note: 'Gõ muộn trên H1' }),
    });
    expectSafe(afterStaleEditH1 === s1, 'edited với readSeq cũ phải trả nguyên tham chiếu state');
    expectSafe(
      afterStaleEditH1.entries[501] === undefined,
      'Không được dựng lại bất kỳ nháp nào từ bản H1 cũ',
    );

    // Case 2: same when H2 no longer contains the mail (prevents invisible orphan draft!).
    let s2 = initState();
    const r2 = s2.readSeq;
    s2 = reviewReducer(s2, {
      type: 'edited',
      readSeq: r2,
      item: itemH1,
      draft: makeDraftFor(itemH1),
    });
    s2 = reviewReducer(s2, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [],
    });
    expectSafe(s2.readSeq === r2 + 1, 'listLoaded rỗng phải tăng readSeq');
    const afterStaleRemoved = reviewReducer(s2, {
      type: 'edited',
      readSeq: r2,
      item: itemH1,
      draft: makeDraftFor(itemH1, { note: 'Gõ muộn trên thư vừa mất' }),
    });
    expectSafe(
      afterStaleRemoved === s2 && afterStaleRemoved.entries[501] === undefined,
      'edited với readSeq cũ sau khi thư rời trang không được tạo nháp vô hình',
    );

    // Case 3: two consecutive edited events with the SAME current readSeq keep BOTH changes!
    let s3 = initState();
    const r3 = s3.readSeq;
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
    s3 = reviewReducer(s3, {
      type: 'edited',
      readSeq: r3,
      item: itemH1,
      draft: makeDraftFor(itemH1, { correct: { tower: false }, note: 'Lần 1' }),
    });
    expectSafe(s3.readSeq === r3, 'edited không được đổi readSeq');
    s3 = reviewReducer(s3, {
      type: 'edited',
      readSeq: r3,
      item: itemB,
      draft: makeDraftFor(itemB, { correct: { contact: false }, note: 'Lần 2' }),
    });
    expectSafe(
      s3.entries[501]?.draft.correct.tower === false &&
        s3.entries[501]?.draft.note === 'Lần 1' &&
        s3.entries[502]?.draft.correct.contact === false &&
        s3.entries[502]?.draft.note === 'Lần 2',
      'Hai edited liền nhau cùng readSeq phải giữ cả hai thay đổi',
    );

    // Case 4: readSeq bumps on mailGone, denied, deniedRetry, ownerChanged, and NEVER resets to 0!
    // Rejected listLoaded (wrong view) does NOT bump readSeq.
    let s4 = initState();
    s4 = reviewReducer(s4, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW + 99,
      items: [],
    });
    expectSafe(s4.readSeq === 0, 'listLoaded khác view bị loại không được tăng readSeq');

    s4 = reviewReducer(s4, { type: 'mailGone', id: 501 });
    expectSafe(s4.readSeq === 1, 'mailGone phải tăng readSeq');

    s4 = reviewReducer(s4, { type: 'denied', error: apiError(403, 'FORBIDDEN') });
    expectSafe(s4.readSeq === 2, 'denied (qua resetScreenState) phải tăng readSeq, không về 0');

    s4 = reviewReducer(s4, { type: 'deniedRetry', view: VIEW + 1 });
    expectSafe(s4.readSeq === 3, 'deniedRetry phải tăng readSeq');

    s4 = reviewReducer(s4, { type: 'ownerChanged', ownerKey: '6:2', view: VIEW + 2 });
    expectSafe(
      s4.readSeq === 4,
      'ownerChanged (qua resetScreenState) phải tăng readSeq, không về 0',
    );
  });

  it('edited ignores changes while saving or in STALE_VERSION, drops when reverted to base, and increments nextSeq purely', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    let state = initState();
    const startSeq = state.nextSeq;

    state = reviewReducer(state, {
      type: 'edited',
      readSeq: state.readSeq,
      item: itemA,
      draft: makeDraftFor(itemA, { correct: { tower: false } }),
    });
    expect(state.nextSeq).toBe(startSeq + 1);
    expect(state.entries[501]?.seq).toBe(startSeq);

    // Reverting to base removes draft without bumping nextSeq.
    state = reviewReducer(state, {
      type: 'edited',
      readSeq: state.readSeq,
      item: itemA,
      draft: reviewDraftFrom(itemA),
    });
    expectSafe(state.entries[501] === undefined, 'Sửa về đúng bản gốc phải xóa nháp');
    expect(state.nextSeq).toBe(startSeq + 1);

    // Editing while saving is ignored.
    state = reviewReducer(state, {
      type: 'edited',
      readSeq: state.readSeq,
      item: itemA,
      draft: makeDraftFor(itemA, { correct: { tower: false } }),
    });
    const seq1 = state.entries[501]!.seq;
    state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seq1 });
    const blockedWhileSaving = reviewReducer(state, {
      type: 'edited',
      readSeq: state.readSeq,
      item: itemA,
      draft: makeDraftFor(itemA, { correct: { tower: true } }),
    });
    expectSafe(
      blockedWhileSaving === state,
      'Đang lưu phải bỏ qua sự kiện sửa và giữ nguyên tham chiếu state',
    );

    // Editing while STALE_VERSION is ignored.
    state = reviewReducer(state, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 501,
      seq: seq1,
      outcome: { kind: 'staleVersion' },
    });
    const blockedWhileConflict = reviewReducer(state, {
      type: 'edited',
      readSeq: state.readSeq,
      item: itemA,
      draft: makeDraftFor(itemA, { correct: { tower: true } }),
    });
    expectSafe(
      blockedWhileConflict === state,
      'Đang xung đột STALE_VERSION phải bỏ qua sự kiện sửa và giữ nguyên tham chiếu state',
    );
  });
});
