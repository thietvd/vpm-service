import type { EmailReviewItemDto, ReviewField } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  apiError,
  makeReviewItem,
  moveReviewItem,
  MOVED_EQUIPMENT,
  REVIEW_HASH_1,
  REVIEW_HASH_2,
  REVIEW_HASH_3,
} from '../../../test/helpers/email-reviews';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import {
  confirmedItem,
  createInitialReviewState,
  isReadingWithheld,
  reviewReducer,
  visibleReviewCards,
  type ReviewEdit,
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

function nullCorrect(
  overrides: Partial<Record<ReviewField, boolean | null>> = {},
): Record<ReviewField, boolean | null> {
  return {
    reference_no: null,
    equipment: null,
    fault_start_time: null,
    fault_description: null,
    tower: null,
    contact: null,
    lifecycle: null,
    ...overrides,
  };
}

function editFrom(rendered: ReviewState, item: EmailReviewItemDto, edit: ReviewEdit): ReviewEvent {
  return {
    type: 'edited',
    ownerKey: rendered.ownerKey,
    view: rendered.view,
    applied: rendered.applied,
    item,
    edit,
  };
}

function applyEdits(
  initial: ReviewState,
  item: EmailReviewItemDto,
  overrides: { correct?: Partial<Record<ReviewField, boolean>>; note?: string } = {},
): ReviewState {
  let state = reviewReducer(initial, editFrom(initial, item, { allCorrect: true }));
  const correctOverrides = overrides.correct ?? { tower: false };
  for (const [field, value] of Object.entries(correctOverrides) as Array<[ReviewField, boolean]>) {
    if (value === false) {
      state = reviewReducer(state, editFrom(state, item, { field, value }));
    }
  }
  if (overrides.note !== undefined) {
    state = reviewReducer(state, editFrom(state, item, { note: overrides.note }));
  }
  return state;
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
        // Edit both A and B with distinct 7-field answers and notes via individual edits.
        state = applyEdits(state, itemA, { correct: draftACorrect, note: draftANote });
        const seqA = state.entries[501]!.seq;
        state = applyEdits(state, itemB, { correct: draftBCorrect, note: draftBNote });
        const seqB = state.entries[502]!.seq;

        // Start saving A.
        state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seqA });

        // Background GET arrives while A is saving.
        state = reviewReducer(state, {
          type: 'listLoaded',
          ownerKey: OWNER,
          view: VIEW,
          items: pCase.reloadItems,
          startedSeq: 0,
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
          markSeq: 0,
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

  it('T05-19 (reducer): from the same post-save v2 state, v1 keeps saved[501] intact while v2 and v3 both delete saved[501]', () => {
    const baseA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const v1 = makeReviewedItem(baseA, 1, { tower: true, note: 'Bản 1' });
    const v2 = makeReviewedItem(baseA, 2, { tower: false, note: 'Bản 2' });
    const v3 = makeReviewedItem(baseA, 3, { tower: false, note: 'Bản 3' });

    let afterSave = initState();
    afterSave = reviewReducer(afterSave, {
      type: 'intentRequested',
      intent: { kind: 'status', status: 'DONE' },
    });
    afterSave = reviewReducer(afterSave, editFrom(afterSave, v1, { field: 'tower', value: false }));
    afterSave = reviewReducer(afterSave, editFrom(afterSave, v1, { note: 'Bản 2' }));
    const seq = afterSave.entries[501]!.seq;
    afterSave = reviewReducer(afterSave, { type: 'saveStarted', id: 501, seq });
    afterSave = reviewReducer(afterSave, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 501,
      seq,
      markSeq: 0,
      outcome: { kind: 'succeeded', item: v2, focus: null },
    });

    expectSafe(
      afterSave.saved[501]?.version === 2 && afterSave.saved[501]?.item === v2,
      'Sau khi lưu trên DONE phải giữ saved[501] ở v2 với đúng item',
    );

    // Branch 1: stale GET returning v1 keeps saved[501] intact (exact version 2 and item v2).
    const afterV1 = reviewReducer(afterSave, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [v1],
      startedSeq: 0,
    });
    expectSafeEqual(
      afterV1.saved[501],
      { version: 2, item: v2 },
      'GET chậm trả v1 phải giữ nguyên saved[501] (version 2 và đủ mọi trường của v2)',
    );
    expectSafe(
      visibleReviewCards(afterV1, [v1])[0]?.review?.version === 2,
      'visibleReviewCards phải giữ v2 thay vì v1 cũ',
    );

    // Branch 2: GET returning EQUAL version v2 MUST delete state.saved[501] directly!
    const afterV2 = reviewReducer(afterSave, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [v2],
      startedSeq: 0,
    });
    expectSafe(
      afterV2.saved[501] === undefined,
      'Khi máy chủ trả đúng phiên bản bằng nhau (v2) thì state.saved[501] phải bị xóa hẳn',
    );

    // Branch 3: GET returning newer version v3 (> 2) MUST delete state.saved[501] directly!
    const afterV3 = reviewReducer(afterSave, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [v3],
      startedSeq: 0,
    });
    expectSafe(
      afterV3.saved[501] === undefined,
      'Khi máy chủ trả phiên bản mới hơn (v3) thì state.saved[501] phải bị xóa hẳn',
    );
  });

  it('T05-23a/b: hidden hides 404/422 immediately regardless of list reference, handles interleaved 404s, discarded draft, and clears on listLoaded', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
    const itemC = makeReviewItem({ id: 503, reading_hash: REVIEW_HASH_3 });

    let state = initState();
    state = applyEdits(state, itemA);
    state = applyEdits(state, itemB);
    const seqA = state.entries[501]!.seq;
    const seqB = state.entries[502]!.seq;
    state = reviewReducer(state, { type: 'sourceToggled', id: 501 });
    state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seqA });
    state = reviewReducer(state, { type: 'saveStarted', id: 502, seq: seqB });

    // Even if A was discarded before 404 arrives -> hidden[A] MUST still be set, with NO notice!
    state = reviewReducer(state, { type: 'draftsDiscarded' });
    state = reviewReducer(state, { type: 'mailGone', id: 501, seq: 11 });
    state = reviewReducer(state, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 501,
      seq: seqA,
      markSeq: 11,
      outcome: { kind: 'gone', error: apiError(404, 'NOT_FOUND') },
    });
    expectSafe(state.hidden[501] === 11, 'Đã bỏ nháp trước khi 404 vẫn phải ẩn A với đúng số dấu');
    expectSafe(state.openSource[501] === undefined, '404 phải đóng thư gốc của A');
    expectSafe(state.notice === null, 'Đã bỏ nháp trước khi 404 thì không hiện câu báo');

    // Second interleaved 404 on B -> BOTH A and B are hidden!
    state = reviewReducer(state, { type: 'mailGone', id: 502, seq: 12 });
    state = reviewReducer(state, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 502,
      seq: seqB,
      markSeq: 12,
      outcome: { kind: 'gone', error: apiError(404, 'NOT_FOUND') },
    });
    expectSafe(
      state.hidden[501] === 11 && state.hidden[502] === 12,
      'Hai PUT 404 xen kẽ phải ẩn cả hai với đúng số dấu',
    );

    const visibleBeforeReload = visibleReviewCards(state, [itemA, itemB, itemC]);
    expectExactIdSet(
      visibleBeforeReload.map((c) => c.email.id),
      [503],
      'Chỉ còn thư C trước khi lượt đọc mới về',
    );

    // Fresh listLoaded with A and C un-hides A (startedSeq >= 11) while keeping B hidden (not in list).
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemA, itemC],
      startedSeq: 12,
    });
    expectSafeEqual(
      state.hidden,
      { 502: 12 },
      'listLoaded mới chỉ có A, C thì gỡ ẩn A và vẫn giữ đúng B trong hidden',
    );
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
    s1 = applyEdits(s1, itemA);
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
      markSeq: 0,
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
    s2 = applyEdits(s2, itemA);
    s2 = reviewReducer(s2, { type: 'dateTyped', from: '2026-12-01', to: '2026-12-10' });
    s2 = reviewReducer(s2, {
      type: 'intentRequested',
      intent: { kind: 'dates', from: '2026-12-01', to: '2026-12-10' },
    });
    s2 = reviewReducer(s2, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [],
      startedSeq: 0,
    });
    expectSafe(s2.intent === null, 'Nháp cuối mất do tải nền phải đóng hộp hỏi');
    expectSafeEqual(
      s2.dateDraft,
      { from: initialFrom, to: initialTo },
      'Ngày trên màn phải quay về đúng applied khi hộp tự đóng do tải nền',
    );

    // Path 3: invalid date typed with NO intent -> must NOT reset dateDraft when draft disappears.
    let s3 = initState();
    s3 = applyEdits(s3, itemA);
    s3 = reviewReducer(s3, { type: 'dateTyped', from: '2026-12-30', to: '2026-12-20' });
    expectSafe(s3.intent === null, 'Ngày sai không được mở intent');
    s3 = reviewReducer(s3, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [],
      startedSeq: 0,
    });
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
      state = applyEdits(state, item);
      const seq = state.entries[id]!.seq;
      state = reviewReducer(state, { type: 'saveStarted', id, seq });
      state = reviewReducer(state, {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id,
        seq,
        markSeq: 0,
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
    state = reviewReducer(state, editFrom(state, doneV1, { field: 'tower', value: false }));
    const seqDone = state.entries[501]!.seq;
    state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seqDone });
    state = reviewReducer(state, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 501,
      seq: seqDone,
      markSeq: 0,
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
      state = applyEdits(state, itemA);
      const seqA = state.entries[501]!.seq;
      state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seqA });

      // Discard A and change filter (status -> STALE), then create draft B.
      state = reviewReducer(state, {
        type: 'intentRequested',
        intent: { kind: 'status', status: 'STALE' },
      });
      state = reviewReducer(state, { type: 'intentConfirmed' });
      state = applyEdits(state, itemB);
      const seqB = state.entries[502]!.seq;

      // Late PUT A returns -> B, focus, notice must be untouched!
      state = reviewReducer(state, {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id: 501,
        seq: seqA,
        markSeq: 0,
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
      state = applyEdits(state, itemA, { correct: { tower: false }, note: 'Nháp cũ' });
      const seq1 = state.entries[501]!.seq;
      state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seq1 });

      // Discard old draft, then re-edit the SAME email 501 -> new seq2!
      state = reviewReducer(state, { type: 'draftsDiscarded' });
      // Clear saving so we can simulate a brand-new edit on the same id with a new seq (e.g. after discard/reopen).
      state = { ...state, saving: {} };
      state = applyEdits(state, itemA, { correct: newCorrect, note: newNote });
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
        markSeq: 0,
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
    deniedState = applyEdits(deniedState, itemB);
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
    state = reviewReducer(state, editFrom(state, itemA, { field: 'tower', value: false }));
    state = reviewReducer(state, editFrom(state, itemB, { field: 'tower', value: false }));
    state = reviewReducer(state, editFrom(state, itemB, { note: 'B v2 kín' }));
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
      markSeq: 0,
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
      { type: 'listLoaded', ownerKey: OWNER, view: VIEW, items: [itemA], startedSeq: 0 },
      editFrom(state, itemA, { field: 'tower', value: false }),
      { type: 'saveBlocked', id: 501, missing: ['tower'] },
      { type: 'saveStarted', id: 501, seq: 1 },
      {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id: 501,
        seq: 1,
        markSeq: 0,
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
      { type: 'mailGone', id: 501, seq: 1 },
    ];

    for (const event of blockedEvents) {
      const next = reviewReducer(state, event);
      expectSafe(
        next === state,
        'Khi đang denied, mọi sự kiện khác ownerChanged/denied/deniedRetry phải trả nguyên tham chiếu state',
      );
    }
  });

  it('T05-29c: succeeded saveFinished from an old view dispatched AFTER deniedRetry returns exact same state reference', () => {
    const itemB = makeReviewedItem(makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }), 1);
    const savedB = makeReviewedItem(itemB, 2, { tower: false, note: 'B v2 lượt cũ' });

    let state = initState();
    state = reviewReducer(state, {
      type: 'intentRequested',
      intent: { kind: 'status', status: 'DONE' },
    });
    state = reviewReducer(state, editFrom(state, itemB, { field: 'tower', value: false }));
    const seqB = state.entries[502]!.seq;
    state = reviewReducer(state, { type: 'saveStarted', id: 502, seq: seqB });
    state = reviewReducer(state, { type: 'denied', error: apiError(403, 'FORBIDDEN') });
    const retried = reviewReducer(state, { type: 'deniedRetry', view: VIEW + 1 });

    const afterLateSave = reviewReducer(retried, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 502,
      seq: seqB,
      markSeq: 0,
      outcome: { kind: 'succeeded', item: savedB, focus: null },
    });

    expectSafe(
      afterLateSave === retried,
      'saveFinished thành công của lượt cũ sau deniedRetry phải trả nguyên tham chiếu state',
    );
    expectSafe(
      Object.keys(afterLateSave.saved).length === 0 &&
        Object.keys(afterLateSave.entries).length === 0,
      'Không được ghi saved hoặc nháp từ lượt cũ sau deniedRetry',
    );
  });

  it('T05-34a: draft on B (H1, v0) -> listLoaded returns identical B -> edited emitted from pre-load state merges both old and new choices', () => {
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_1 });
    let state = initState();
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemB],
      startedSeq: 0,
    });
    state = reviewReducer(state, editFrom(state, itemB, { field: 'tower', value: false }));
    const renderedBeforeReload = state;

    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_1 })],
      startedSeq: 0,
    });
    state = reviewReducer(state, editFrom(renderedBeforeReload, itemB, { note: 'Ghi chú mới' }));

    expectEntrySnapshot(state.entries[502], {
      seq: 2,
      correct: nullCorrect({ tower: false }),
      note: 'Ghi chú mới',
      base_version: 0,
      reading_hash: REVIEW_HASH_1,
      problem: null,
      hasPending: false,
    });
    expectSafe(state.notice === null, 'Tải lại y như cũ không được tạo thông báo');
  });

  it('T05-34b: no draft yet on B (H1, v0) -> listLoaded returns identical B -> edited emitted from pre-load state creates exact draft', () => {
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_1 });
    let state = initState();
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemB],
      startedSeq: 0,
    });
    const renderedBeforeReload = state;

    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_1 })],
      startedSeq: 0,
    });
    state = reviewReducer(
      state,
      editFrom(renderedBeforeReload, itemB, { field: 'contact', value: false }),
    );

    expectEntrySnapshot(state.entries[502], {
      seq: 1,
      correct: nullCorrect({ contact: false }),
      note: '',
      base_version: 0,
      reading_hash: REVIEW_HASH_1,
      problem: null,
      hasPending: false,
    });
  });

  it('T05-34c: mailGone A in between still accepts edit on B emitted from prior rendered state', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
    let state = initState();
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemA, itemB],
      startedSeq: 0,
    });
    const renderedBeforeGone = state;

    state = reviewReducer(state, { type: 'mailGone', id: 501, seq: 7 });
    state = reviewReducer(
      state,
      editFrom(renderedBeforeGone, itemB, { field: 'tower', value: false }),
    );

    expectSafe(state.hidden[501] === 7, 'Thư A phải bị đánh dấu hidden với đúng số dấu');
    expectEntrySnapshot(state.entries[502], {
      seq: 1,
      correct: nullCorrect({ tower: false }),
      note: '',
      base_version: 0,
      reading_hash: REVIEW_HASH_2,
      problem: null,
      hasPending: false,
    });
  });

  it('T05-34d: multiple edited events on the SAME card from the SAME rendered state preserve field, note, and allCorrect together', () => {
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_1 });
    let state = initState();
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemB],
      startedSeq: 0,
    });
    const rendered = state;

    state = reviewReducer(state, editFrom(rendered, itemB, { field: 'tower', value: false }));
    state = reviewReducer(state, editFrom(rendered, itemB, { note: 'Ghi chú giữ nguyên' }));
    expectEntrySnapshot(state.entries[502], {
      seq: 2,
      correct: nullCorrect({ tower: false }),
      note: 'Ghi chú giữ nguyên',
      base_version: 0,
      reading_hash: REVIEW_HASH_1,
      problem: null,
      hasPending: false,
    });

    // Interleave Mark all correct from the SAME rendered state -> all 7 fields true AND note stays!
    state = reviewReducer(state, editFrom(rendered, itemB, { allCorrect: true }));
    expectEntrySnapshot(state.entries[502], {
      seq: 3,
      correct: fullCorrect(),
      note: 'Ghi chú giữ nguyên',
      base_version: 0,
      reading_hash: REVIEW_HASH_1,
      problem: null,
      hasPending: false,
    });
  });

  it('T05-34e: draft H1 -> listLoaded H2 (draft dropped with notice) -> late edited on H1 returns same state with no draft', () => {
    const itemH1 = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_1 });
    const itemH2 = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    let state = initState();
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemH1],
      startedSeq: 0,
    });
    state = reviewReducer(state, editFrom(state, itemH1, { field: 'tower', value: false }));
    const renderedH1 = state;

    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemH2],
      startedSeq: 0,
    });
    expectSafe(state.entries[502] === undefined, 'listLoaded H2 phải xóa nháp H1');
    expectSafeEqual(
      state.notice,
      { kind: 'readingChanged' },
      'listLoaded H2 phải hiện thông báo readingChanged',
    );

    const afterLate = reviewReducer(
      state,
      editFrom(renderedH1, itemH1, { field: 'contact', value: false }),
    );
    expectSafe(afterLate === state, 'edited H1 muộn sau listLoaded H2 phải trả nguyên state');
    expectSafe(afterLate.entries[502] === undefined, 'Không được dựng lại nháp H1');
  });

  it('T05-34f: no draft, B changes from v1 to v2 with same hash -> late edited on v1 returns same state with no draft', () => {
    const baseB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_1 });
    const bV1 = makeReviewedItem(baseB, 1, { tower: true });
    const bV2 = makeReviewedItem(baseB, 2, { tower: true });

    let state = initState();
    state = reviewReducer(state, {
      type: 'intentRequested',
      intent: { kind: 'status', status: 'DONE' },
    });
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [bV1],
      startedSeq: 0,
    });
    const renderedV1 = state;

    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [bV2],
      startedSeq: 0,
    });
    const afterLate = reviewReducer(
      state,
      editFrom(renderedV1, bV1, { field: 'tower', value: false }),
    );
    expectSafe(afterLate === state, 'edited v1 muộn sau khi known lên v2 phải trả nguyên state');
    expectSafe(afterLate.entries[502] === undefined, 'Không được tạo nháp từ v1 cũ');
  });

  it('T05-34g: listLoaded drops B from page -> late edited on B returns same state with no draft', () => {
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_1 });
    let state = initState();
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemB],
      startedSeq: 0,
    });
    const rendered = state;

    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [],
      startedSeq: 0,
    });
    const afterLate = reviewReducer(
      state,
      editFrom(rendered, itemB, { field: 'tower', value: false }),
    );
    expectSafe(afterLate === state, 'edited thư đã rời trang phải trả nguyên state');
    expectSafe(afterLate.entries[502] === undefined, 'Không được tạo nháp vô hình');
  });

  it('T05-34h: saved protection in both directions (TODO rejects stale v0 before reload; DONE accepts just-saved v2 while known still holds v1)', () => {
    const baseB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_1 });
    const bV1 = makeReviewedItem(baseB, 1, { tower: true });
    const bV2 = makeReviewedItem(baseB, 2, { tower: false, note: 'Đã lưu v2' });

    // Direction 1: TODO tab — saved v1 (list not reloaded yet, known still holds v0) -> edited on v0 MUST be rejected!
    let todo = initState();
    todo = reviewReducer(todo, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [baseB],
      startedSeq: 0,
    });
    const renderedTodo = todo;
    todo = applyEdits(todo, baseB);
    const seqTodo = todo.entries[502]!.seq;
    todo = reviewReducer(todo, { type: 'saveStarted', id: 502, seq: seqTodo });
    todo = reviewReducer(todo, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 502,
      seq: seqTodo,
      markSeq: 0,
      outcome: { kind: 'succeeded', item: bV1, focus: null },
    });
    const afterStaleTodoEdit = reviewReducer(
      todo,
      editFrom(renderedTodo, baseB, { field: 'tower', value: false }),
    );
    expectSafe(
      afterStaleTodoEdit === todo && afterStaleTodoEdit.entries[502] === undefined,
      'Ở TODO vừa lưu v1 (danh sách chưa về), edited bản v0 phải bị từ chối',
    );

    // Direction 2: DONE tab — known holds v1, saved v2 (list not reloaded yet) -> edited on just-saved v2 MUST create draft with base_version 2!
    let done = initState();
    done = reviewReducer(done, {
      type: 'intentRequested',
      intent: { kind: 'status', status: 'DONE' },
    });
    done = reviewReducer(done, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [bV1],
      startedSeq: 0,
    });
    done = reviewReducer(done, editFrom(done, bV1, { field: 'tower', value: false }));
    const seqDone = done.entries[502]!.seq;
    done = reviewReducer(done, { type: 'saveStarted', id: 502, seq: seqDone });
    done = reviewReducer(done, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 502,
      seq: seqDone,
      markSeq: 0,
      outcome: { kind: 'succeeded', item: bV2, focus: null },
    });
    // Reject branch A: saved.item has H1 v2, but edited item has DIFFERENT hash (H2) at v2 -> MUST be rejected!
    const bV2OtherHash = makeReviewedItem(
      makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }),
      2,
      { tower: false, note: 'Đã lưu v2' },
    );
    const afterWrongHashV2 = reviewReducer(
      done,
      editFrom(done, bV2OtherHash, { field: 'contact', value: false }),
    );
    expectSafe(
      afterWrongHashV2 === done && afterWrongHashV2.entries[502] === undefined,
      'edited v2 khác reading_hash với saved.item phải bị từ chối',
    );

    // Reject branch B: saved.item has H1 v2, but edited item has HIGHER version (v3) -> MUST be rejected!
    const bV3 = makeReviewedItem(baseB, 3, { tower: false, note: 'Bản v3' });
    const afterHigherV3 = reviewReducer(
      done,
      editFrom(done, bV3, { field: 'contact', value: false }),
    );
    expectSafe(
      afterHigherV3 === done && afterHigherV3.entries[502] === undefined,
      'edited bản v3 cao hơn bản vừa lưu v2 phải bị từ chối',
    );

    const afterEditV2 = reviewReducer(
      done,
      editFrom(done, bV2, { field: 'contact', value: false }),
    );
    expectEntrySnapshot(afterEditV2.entries[502], {
      seq: 2,
      correct: fullCorrect({ tower: false, contact: false }),
      note: 'Đã lưu v2',
      base_version: 2,
      reading_hash: REVIEW_HASH_1,
      problem: null,
      hasPending: false,
    });
  });

  it('T05-34i: changing page, ownerKey, or view individually rejects edited emitted from prior state', () => {
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_1 });

    // Subcase 1: applied (page) changed.
    let sPage = initState();
    sPage = reviewReducer(sPage, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemB],
      startedSeq: 0,
    });
    const beforePage = sPage;
    sPage = reviewReducer(sPage, { type: 'intentRequested', intent: { kind: 'page', page: 2 } });
    const afterPageEdit = reviewReducer(
      sPage,
      editFrom(beforePage, itemB, { field: 'tower', value: false }),
    );
    expectSafe(
      afterPageEdit === sPage && afterPageEdit.entries[502] === undefined,
      'Đổi trang thì edited từ applied cũ phải bị từ chối',
    );

    // Subcase 2: ownerKey changed (same view and applied reference to isolate ownerKey check).
    const beforeOwner = initState();
    const afterOwner: ReviewState = { ...beforeOwner, ownerKey: '99:2' };
    const afterOwnerEdit = reviewReducer(
      afterOwner,
      editFrom(beforeOwner, itemB, { field: 'tower', value: false }),
    );
    expectSafe(
      afterOwnerEdit === afterOwner && afterOwnerEdit.entries[502] === undefined,
      'Đổi ownerKey thì edited cũ phải bị từ chối',
    );

    // Subcase 3: view changed (denied + deniedRetry; same ownerKey and applied reference).
    let sView = initState();
    const beforeView = sView;
    sView = reviewReducer(sView, { type: 'denied', error: apiError(403, 'FORBIDDEN') });
    sView = reviewReducer(sView, { type: 'deniedRetry', view: VIEW + 1 });
    const afterViewEdit = reviewReducer(
      sView,
      editFrom(beforeView, itemB, { field: 'tower', value: false }),
    );
    expectSafe(
      afterViewEdit === sView && afterViewEdit.entries[502] === undefined,
      'Đổi lượt xem thì edited từ view cũ phải bị từ chối',
    );
  });

  it('T05-34j: mailGone B rejects edited on B with no draft created', () => {
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_1 });
    let state = initState();
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemB],
      startedSeq: 0,
    });
    const rendered = state;
    state = reviewReducer(state, { type: 'mailGone', id: 502, seq: 9 });
    const afterGoneEdit = reviewReducer(
      state,
      editFrom(rendered, itemB, { field: 'tower', value: false }),
    );
    expectSafe(
      afterGoneEdit === state && afterGoneEdit.entries[502] === undefined,
      'Sau mailGone B thì edited B phải trả nguyên state, không tạo nháp',
    );
  });

  it('T05-34k: with existing draft (H1, v1), edited with mismatched hash (H2, v1) or mismatched version (H1, v2) leaves draft intact', () => {
    const baseB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_1 });
    const bH1V1 = makeReviewedItem(baseB, 1, { tower: true });
    const bH2V1 = makeReviewedItem(baseB, 1, { reading_hash: REVIEW_HASH_2, tower: true });
    const bH1V2 = makeReviewedItem(baseB, 2, { reading_hash: REVIEW_HASH_1, tower: true });

    let state = initState();
    state = reviewReducer(state, {
      type: 'intentRequested',
      intent: { kind: 'status', status: 'DONE' },
    });
    state = reviewReducer(state, editFrom(state, bH1V1, { field: 'tower', value: false }));
    state = reviewReducer(state, editFrom(state, bH1V1, { note: 'Nháp gốc H1 v1' }));
    const draftSeq = state.entries[502]!.seq;

    // Mismatched hash (H2, v1).
    const afterWrongHash = reviewReducer(
      state,
      editFrom(state, bH2V1, { field: 'contact', value: false }),
    );
    expectSafe(afterWrongHash === state, 'edited sai hash trên nháp đang có phải trả nguyên state');
    expectEntrySnapshot(afterWrongHash.entries[502], {
      seq: draftSeq,
      correct: fullCorrect({ tower: false }),
      note: 'Nháp gốc H1 v1',
      base_version: 1,
      reading_hash: REVIEW_HASH_1,
      problem: null,
      hasPending: false,
    });

    // Mismatched version (H1, v2).
    const afterWrongVersion = reviewReducer(
      state,
      editFrom(state, bH1V2, { field: 'contact', value: false }),
    );
    expectSafe(
      afterWrongVersion === state,
      'edited sai phiên bản trên nháp đang có phải trả nguyên state',
    );
    expectEntrySnapshot(afterWrongVersion.entries[502], {
      seq: draftSeq,
      correct: fullCorrect({ tower: false }),
      note: 'Nháp gốc H1 v1',
      base_version: 1,
      reading_hash: REVIEW_HASH_1,
      problem: null,
      hasPending: false,
    });
  });

  it('T05-34m: on DONE, after listLoaded([B v1]) -> saveFinished(B v2) -> listLoaded([]) (B left page), late edited(B v2) returns same state with empty entries and empty visibleReviewCards', () => {
    const baseB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_1 });
    const bV1 = makeReviewedItem(baseB, 1, { tower: true });
    const bV2 = makeReviewedItem(baseB, 2, { tower: false, note: 'B v2 vừa lưu' });

    let state = initState();
    state = reviewReducer(state, {
      type: 'intentRequested',
      intent: { kind: 'status', status: 'DONE' },
    });
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [bV1],
      startedSeq: 0,
    });
    state = reviewReducer(state, editFrom(state, bV1, { field: 'tower', value: false }));
    const seq = state.entries[502]!.seq;
    state = reviewReducer(state, { type: 'saveStarted', id: 502, seq });
    state = reviewReducer(state, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 502,
      seq,
      markSeq: 0,
      outcome: { kind: 'succeeded', item: bV2, focus: null },
    });
    const renderedBeforeLeave = state;

    // B leaves the page on reload -> known is {} (no 502), visibleReviewCards is [].
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [],
      startedSeq: 0,
    });
    expectSafe(
      visibleReviewCards(state, []).length === 0,
      'Sau listLoaded([]) không còn thẻ nào hiện',
    );

    // Late edited on B v2 MUST be rejected so no invisible orphan draft is created!
    const afterLate = reviewReducer(
      state,
      editFrom(renderedBeforeLeave, bV2, { note: 'Gõ muộn sau khi rời trang' }),
    );
    expectSafe(
      afterLate === state,
      'edited B v2 sau khi B đã rời trang phải trả nguyên tham chiếu state',
    );
    expectSafe(
      Object.keys(afterLate.entries).length === 0,
      'entries phải rỗng, không được tạo nháp vô hình',
    );
    expectSafe(visibleReviewCards(afterLate, []).length === 0, 'visibleReviewCards vẫn phải rỗng');
  });

  it('edited ignores changes while saving or in STALE_VERSION, drops when reverted to base, and increments nextSeq purely', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    let state = initState();
    const startSeq = state.nextSeq;

    state = reviewReducer(state, editFrom(state, itemA, { note: 'Tạm' }));
    expect(state.nextSeq).toBe(startSeq + 1);
    expect(state.entries[501]?.seq).toBe(startSeq);

    // Reverting to base removes draft without bumping nextSeq.
    state = reviewReducer(state, editFrom(state, itemA, { note: '' }));
    expectSafe(state.entries[501] === undefined, 'Sửa về đúng bản gốc phải xóa nháp');
    expect(state.nextSeq).toBe(startSeq + 1);

    // Editing while saving is ignored.
    state = applyEdits(state, itemA, { correct: { tower: false } });
    const seq1 = state.entries[501]!.seq;
    state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seq1 });
    const blockedWhileSaving = reviewReducer(
      state,
      editFrom(state, itemA, { field: 'tower', value: true }),
    );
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
      markSeq: 0,
      outcome: { kind: 'staleVersion' },
    });
    const blockedWhileConflict = reviewReducer(
      state,
      editFrom(state, itemA, { field: 'tower', value: true }),
    );
    expectSafe(
      blockedWhileConflict === state,
      'Đang xung đột STALE_VERSION phải bỏ qua sự kiện sửa và giữ nguyên tham chiếu state',
    );
  });

  it('T05-40 (reducer): mailGone always increments goneGen even when already hidden; saveFinished(gone) hides without incrementing goneGen', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    let state = initState();
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemA],
      startedSeq: 0,
    });
    state = applyEdits(state, itemA, { note: 'Nháp A' });
    const seq = state.entries[501]!.seq;
    state = reviewReducer(state, { type: 'saveStarted', id: 501, seq });

    // 422 EMAIL_STATE_NOT_ALLOWED -> saveFinished(gone) hides A without incrementing goneGen.
    state = reviewReducer(state, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 501,
      seq,
      markSeq: 4,
      outcome: { kind: 'gone', error: apiError(422, 'EMAIL_STATE_NOT_ALLOWED') },
    });
    expectSafe(state.hidden[501] === 4, 'saveFinished(gone) phải ẩn thư A với đúng markSeq 4');
    expect(state.goneGen[501]).toBeUndefined();

    // mailGone arriving while hidden[501] is already set MUST still increment goneGen!
    state = reviewReducer(state, { type: 'mailGone', id: 501, seq: 5 });
    expect(state.goneGen[501]).toBe(1);
    expectSafe(state.hidden[501] === 5, 'mailGone phải cập nhật hidden[501] sang seq 5');

    // A second mailGone while still hidden MUST increment goneGen again!
    state = reviewReducer(state, { type: 'mailGone', id: 501, seq: 6 });
    expect(state.goneGen[501]).toBe(2);
    expectSafe(state.hidden[501] === 6, 'mailGone lần 2 phải cập nhật hidden[501] sang seq 6');
  });

  it('T05-44c (reducer): listLoaded containing A with startedSeq < mark keeps A hidden and rejects edits; startedSeq === mark and > mark both un-hide A', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    let base = initState();
    base = reviewReducer(base, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemA, itemB],
      startedSeq: 1,
    });
    const renderedBeforeGone = base;
    base = reviewReducer(base, { type: 'mailGone', id: 501, seq: 10 });
    expectSafe(base.hidden[501] === 10, 'mailGone phải lưu hidden[501] = 10');

    // Case 1: startedSeq < hidden[501] (9 < 10) -> A MUST stay hidden and MUST NOT build a draft!
    const afterOlder = reviewReducer(base, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemA, itemB],
      startedSeq: 9,
    });
    expectSafe(afterOlder.hidden[501] === 10, 'startedSeq < dấu phải giữ nguyên hidden[501] = 10');
    expectExactIdSet(
      visibleReviewCards(afterOlder, [itemA, itemB]).map((c) => c.email.id),
      [502],
      'Danh sách cũ (startedSeq < dấu) vẫn phải ẩn A',
    );
    const editWhileStillHidden = reviewReducer(
      afterOlder,
      editFrom(renderedBeforeGone, itemA, { field: 'tower', value: false }),
    );
    expectSafe(
      editWhileStillHidden === afterOlder && editWhileStillHidden.entries[501] === undefined,
      'Danh sách cũ có A cũng không được dựng lại nháp cho A',
    );

    // Case 2: startedSeq === hidden[501] (10 === 10) -> A MUST un-hide!
    const afterEqual = reviewReducer(base, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemA, itemB],
      startedSeq: 10,
    });
    expectSafe(afterEqual.hidden[501] === undefined, 'startedSeq === dấu phải gỡ ẩn A');
    expectExactIdSet(
      visibleReviewCards(afterEqual, [itemA, itemB]).map((c) => c.email.id),
      [501, 502],
      'startedSeq === dấu phải hiện lại A',
    );

    // Case 3: startedSeq > hidden[501] (11 > 10) -> A MUST un-hide!
    const afterNewer = reviewReducer(base, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemA, itemB],
      startedSeq: 11,
    });
    expectSafe(afterNewer.hidden[501] === undefined, 'startedSeq > dấu phải gỡ ẩn A');
    expectExactIdSet(
      visibleReviewCards(afterNewer, [itemA, itemB]).map((c) => c.email.id),
      [501, 502],
      'startedSeq > dấu phải hiện lại A',
    );
  });

  it('T05-44b/d (reducer, M18, M25): mailGone cuts in-flight save with or without draft, preserves B state, obeys full 6-cell cut table, and keeps existing hidden seq in both gone branches', () => {
    const baseA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const baseB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
    const aV1 = makeReviewedItem(baseA, 1, { tower: true, note: 'Bản 1' });
    const aV2 = makeReviewedItem(baseA, 2, { tower: false, note: 'Bản 2' });
    const bV1 = makeReviewedItem(baseB, 1, { tower: true, note: 'Bản B1' });
    const bV2 = makeReviewedItem(baseB, 2, { tower: false, note: 'Bản B2' });

    const seedWithB = (mode: 'matchingDraft' | 'discardedDraft' | 'newerDraft') => {
      let s = initState();
      s = reviewReducer(s, {
        type: 'intentRequested',
        intent: { kind: 'status', status: 'DONE' },
      });
      s = reviewReducer(s, {
        type: 'listLoaded',
        ownerKey: OWNER,
        view: VIEW,
        items: [aV1, bV1],
        startedSeq: 1,
      });
      // Seed B with entries, saved, openSource, and missing so we prove mailGone / cut never touch B!
      s = reviewReducer(s, editFrom(s, bV1, { field: 'tower', value: false }));
      const bSeq = s.entries[502]!.seq;
      s = reviewReducer(s, { type: 'saveStarted', id: 502, seq: bSeq });
      s = reviewReducer(s, {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id: 502,
        seq: bSeq,
        markSeq: 2,
        outcome: { kind: 'succeeded', item: bV2, focus: null },
      });
      s = reviewReducer(s, editFrom(s, bV2, { note: 'Nháp B độc lập' }));
      s = reviewReducer(s, { type: 'sourceToggled', id: 502 });
      s = { ...s, missing: { ...s.missing, 502: ['tower'] } };

      // Start save on A.
      s = reviewReducer(s, editFrom(s, aV1, { field: 'tower', value: false }));
      const seq = s.entries[501]!.seq;
      s = reviewReducer(s, { type: 'saveStarted', id: 501, seq });

      if (mode === 'discardedDraft') {
        // User discarded draft A (e.g. switched tabs & confirmed Discard) while PUT A is still in flight;
        // re-seed B right after so B has all four fields intact when mailGone(501) fires.
        s = {
          ...s,
          entries: { 502: s.entries[502]! },
        };
      } else if (mode === 'newerDraft') {
        // Synthetic newer draft on A with seq > saving[501] to cover the "nháp mới hơn lượt gửi" cell.
        s = {
          ...s,
          nextSeq: s.nextSeq + 1,
          entries: {
            ...s.entries,
            501: { ...s.entries[501]!, seq: s.nextSeq },
          },
        };
      }

      const bBefore = {
        entry: structuredClone(s.entries[502]!),
        saved: structuredClone(s.saved[502]!),
        openSource: s.openSource[502],
        missing: structuredClone(s.missing[502]!),
      };

      s = reviewReducer(s, { type: 'mailGone', id: 501, seq: 10 });
      const expectedNotify = mode === 'matchingDraft';
      expectSafe(s.entries[501] === undefined, 'mailGone phải luôn bỏ nháp A');
      expectSafe(s.saving[501] === seq, 'mailGone giữ saving[501] cho đến khi saveFinished về');
      expectSafeEqual(
        s.cut[501],
        { seq, notify: expectedNotify },
        'mailGone phải ghi cut[501] = { seq, notify } đúng theo trạng thái nháp',
      );
      expectSafeEqual(
        {
          entry: s.entries[502],
          saved: s.saved[502],
          openSource: s.openSource[502],
          missing: s.missing[502],
        },
        bBefore,
        'mailGone A không được làm thay đổi entries, saved, openSource hay missing của thư B',
      );
      return { state: s, seq, bBefore };
    };

    // Repeated mailGone MUST preserve cut (including notify: true even though entries[501] is now gone)!
    {
      const { state, seq, bBefore } = seedWithB('matchingDraft');
      const afterSecondGone = reviewReducer(state, { type: 'mailGone', id: 501, seq: 11 });
      expectSafeEqual(
        afterSecondGone.cut[501],
        { seq, notify: true },
        'mailGone lặp lại phải giữ nguyên cut và notify: true có sẵn',
      );
      expectSafe(afterSecondGone.hidden[501] === 11, 'mailGone lặp lại phải cập nhật số dấu ẩn');
      expectSafeEqual(
        {
          entry: afterSecondGone.entries[502],
          saved: afterSecondGone.saved[502],
          openSource: afterSecondGone.openSource[502],
          missing: afterSecondGone.missing[502],
        },
        bBefore,
        'mailGone lặp lại không được đụng thư B',
      );
    }

    // Filter/page change keeps cut along with saving; resetScreenState (denied / ownerChanged) clears cut.
    {
      const { state, seq } = seedWithB('matchingDraft');
      const afterTab = reviewReducer(state, {
        type: 'intentRequested',
        intent: { kind: 'status', status: 'TODO' },
      });
      const confirmedTab = reviewReducer(afterTab, { type: 'intentConfirmed' });
      expectSafeEqual(confirmedTab.cut[501], { seq, notify: true }, 'Đổi thẻ giữ cut cùng saving');
      expectSafe(confirmedTab.saving[501] === seq, 'Đổi thẻ giữ saving');
      const afterPage = reviewReducer(confirmedTab, { type: 'pageClamped', page: 2 });
      expectSafeEqual(afterPage.cut[501], { seq, notify: true }, 'Đổi trang giữ cut cùng saving');
      const afterDenied = reviewReducer(afterPage, {
        type: 'denied',
        error: apiError(403, 'FORBIDDEN'),
      });
      expectSafe(Object.keys(afterDenied.cut).length === 0, 'denied phải xóa sạch cut');
      const afterOwner = reviewReducer(afterPage, {
        type: 'ownerChanged',
        ownerKey: '9:2',
        view: VIEW + 1,
      });
      expectSafe(Object.keys(afterOwner.cut).length === 0, 'ownerChanged phải xóa sạch cut');
    }

    // Full 6-cell M18 matrix (plus staleVersion & dropped) across matchingDraft, discardedDraft, and newerDraft;
    // compare ENTIRE resulting state (including untouched B and hidden seq preservation 10 vs markSeq 15)!
    const errGone = apiError(404, 'NOT_FOUND');
    const errReading = apiError(409, 'EMAIL_READING_CHANGED');
    const errFailed = apiError(500, 'INTERNAL_ERROR');

    for (const mode of ['matchingDraft', 'discardedDraft', 'newerDraft'] as const) {
      const notify = mode === 'matchingDraft';
      const cases: Array<{
        outcome: SaveOutcome;
        expectedNotice: { kind: 'error'; error: unknown } | null;
      }> = [
        {
          outcome: { kind: 'succeeded', item: aV2, focus: { kind: 'card', id: 501 } },
          expectedNotice: null,
        },
        {
          outcome: { kind: 'gone', error: errGone },
          expectedNotice: notify ? { kind: 'error', error: errGone } : null,
        },
        {
          outcome: { kind: 'readingChanged', error: errReading },
          expectedNotice: notify ? { kind: 'error', error: errReading } : null,
        },
        {
          outcome: { kind: 'failed', error: errFailed },
          expectedNotice: notify ? { kind: 'error', error: errFailed } : null,
        },
        { outcome: { kind: 'staleVersion' }, expectedNotice: null },
        { outcome: { kind: 'dropped' }, expectedNotice: null },
      ];

      for (const { outcome, expectedNotice } of cases) {
        const { state, seq } = seedWithB(mode);
        // For 200: simulate fresh GET returning A v1 before old PUT v2 arrives (M18 / T05-44d).
        const beforeFinish =
          outcome.kind === 'succeeded'
            ? reviewReducer(state, {
                type: 'listLoaded',
                ownerKey: OWNER,
                view: VIEW,
                items: [aV1, bV2],
                startedSeq: 10,
              })
            : state;
        const expectedFullState: ReviewState = {
          ...beforeFinish,
          saving: {},
          cut: {},
          hidden:
            outcome.kind === 'gone' ? { ...beforeFinish.hidden, 501: 10 } : beforeFinish.hidden,
          notice: expectedNotice,
        };

        const after = reviewReducer(beforeFinish, {
          type: 'saveFinished',
          ownerKey: OWNER,
          view: VIEW,
          id: 501,
          seq,
          markSeq: 15,
          outcome,
        });

        expectSafeEqual(
          after,
          expectedFullState,
          'Toàn bộ state sau saveFinished của lượt bị cắt phải khớp bảng M18 và giữ nguyên B',
        );
        if (outcome.kind === 'succeeded') {
          expectSafe(
            visibleReviewCards(after, [aV1, bV2])[0]?.review?.version === 1,
            'Thẻ A phải giữ bản GET v1, không bị bản PUT v2 đè',
          );
        }
      }
    }

    // M25 #2 (branch 1: cut gone): hidden[501] already 10 vs markSeq 15 -> keeps 10; if un-hidden first -> uses 15!
    {
      const { state, seq } = seedWithB('matchingDraft');
      const withExistingHidden = reviewReducer(state, {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id: 501,
        seq,
        markSeq: 15,
        outcome: { kind: 'gone', error: errGone },
      });
      expectSafe(
        withExistingHidden.hidden[501] === 10,
        'Nhánh cut gone phải giữ hidden[501] = 10 có sẵn thay vì ghi đè bằng markSeq 15',
      );

      const unhiddenFirst = reviewReducer(state, {
        type: 'listLoaded',
        ownerKey: OWNER,
        view: VIEW,
        items: [aV1, bV2],
        startedSeq: 10,
      });
      expectSafe(unhiddenFirst.hidden[501] === undefined, 'listLoaded startedSeq 10 phải gỡ ẩn A');
      const afterGoneNoPrior = reviewReducer(unhiddenFirst, {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id: 501,
        seq,
        markSeq: 15,
        outcome: { kind: 'gone', error: errGone },
      });
      expectSafe(
        afterGoneNoPrior.hidden[501] === 15,
        'Nhánh cut gone khi chưa có hidden[501] phải đặt đúng markSeq 15',
      );
    }

    // M25 #2 (branch 2: non-cut gone): hidden[501] already 10 vs markSeq 15 -> keeps 10; when undefined -> uses 15!
    {
      let s = initState();
      s = reviewReducer(s, {
        type: 'listLoaded',
        ownerKey: OWNER,
        view: VIEW,
        items: [baseA, baseB],
        startedSeq: 1,
      });
      // mailGone without saving -> sets hidden[501] = 10 and leaves cut empty.
      s = reviewReducer(s, { type: 'mailGone', id: 501, seq: 10 });
      expectSafe(
        s.cut[501] === undefined && s.hidden[501] === 10,
        'Phải vào nhánh non-cut với hidden 10',
      );
      const afterNonCutExisting = reviewReducer(s, {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id: 501,
        seq: 99,
        markSeq: 15,
        outcome: { kind: 'gone', error: errGone },
      });
      expectSafe(
        afterNonCutExisting.hidden[501] === 10,
        'Nhánh non-cut gone phải giữ hidden[501] = 10 có sẵn thay vì ghi đè bằng markSeq 15',
      );

      let sFresh = initState();
      sFresh = reviewReducer(sFresh, {
        type: 'listLoaded',
        ownerKey: OWNER,
        view: VIEW,
        items: [baseA],
        startedSeq: 1,
      });
      sFresh = applyEdits(sFresh, baseA);
      const freshSeq = sFresh.entries[501]!.seq;
      sFresh = reviewReducer(sFresh, { type: 'saveStarted', id: 501, seq: freshSeq });
      const afterNonCutFresh = reviewReducer(sFresh, {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id: 501,
        seq: freshSeq,
        markSeq: 15,
        outcome: { kind: 'gone', error: apiError(422, 'EMAIL_STATE_NOT_ALLOWED') },
      });
      expectSafe(
        afterNonCutFresh.hidden[501] === 15,
        'Nhánh non-cut gone khi chưa có hidden[501] phải đặt đúng markSeq 15',
      );
    }
  });

  it('A4 (reducer): isReadingWithheld covers all 4 cases for STALE_VERSION and saving cards, closes openSource when withheld, and blocks sourceToggled while withheld', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemAHash2 = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_2 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    // Case 1: known === null (chưa có danh sách) -> false even when entry exists!
    let sNoList = initState();
    sNoList = applyEdits(sNoList, itemA);
    expectSafe(sNoList.known === null, 'Ban đầu known phải là null');
    expectSafe(
      !isReadingWithheld(sNoList, 501),
      'Khi chưa có danh sách (known === null) thì isReadingWithheld phải là false',
    );

    // Case 1b (A4): known !== null mà không có entries[id] (cả id có trong known lẫn id 999 ngoài known) -> false!
    const sLoadedNoEntries = reviewReducer(initState(), {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemA, itemB],
      startedSeq: 1,
    });
    expectSafe(
      sLoadedNoEntries.known !== null &&
        sLoadedNoEntries.entries[501] === undefined &&
        sLoadedNoEntries.entries[999] === undefined,
      'Đã tải danh sách (known !== null) và không có entry cho 501 lẫn 999',
    );
    expectSafe(
      !isReadingWithheld(sLoadedNoEntries, 501),
      'known !== null có khóa 501 nhưng không có entries[501] thì isReadingWithheld phải là false',
    );
    expectSafe(
      !isReadingWithheld(sLoadedNoEntries, 999),
      'known !== null và không có entries[999] thì isReadingWithheld phải là false',
    );

    // Prepare STALE_VERSION card on 501 and saving card on 502, both with openSource = true.
    let s = initState();
    s = reviewReducer(s, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemA, itemB],
      startedSeq: 1,
    });
    s = applyEdits(s, itemA);
    s = applyEdits(s, itemB);
    const seqA = s.entries[501]!.seq;
    const seqB = s.entries[502]!.seq;
    s = reviewReducer(s, { type: 'sourceToggled', id: 501 });
    s = reviewReducer(s, { type: 'sourceToggled', id: 502 });
    s = reviewReducer(s, { type: 'saveStarted', id: 501, seq: seqA });
    s = reviewReducer(s, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 501,
      seq: seqA,
      markSeq: 2,
      outcome: { kind: 'staleVersion' },
    });
    s = reviewReducer(s, { type: 'saveStarted', id: 502, seq: seqB });

    // Case 2: còn trong danh sách cùng vân tay -> false for both STALE_VERSION and saving!
    expectSafe(
      !isReadingWithheld(s, 501),
      'Thẻ STALE_VERSION còn trong danh sách cùng vân tay phải là false',
    );
    expectSafe(
      !isReadingWithheld(s, 502),
      'Thẻ đang lưu còn trong danh sách cùng vân tay phải là false',
    );

    // Case 3: còn trong danh sách nhưng khác vân tay -> true for both, and openSource is closed!
    const itemBHash3 = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_3 });
    const sDiffHash = reviewReducer(s, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [itemAHash2, itemBHash3],
      startedSeq: 3,
    });
    expectSafe(
      isReadingWithheld(sDiffHash, 501),
      'Thẻ STALE_VERSION khác vân tay trong danh sách mới phải là true',
    );
    expectSafe(
      isReadingWithheld(sDiffHash, 502),
      'Thẻ đang lưu khác vân tay trong danh sách mới phải là true',
    );
    expectSafe(
      sDiffHash.openSource[501] === undefined && sDiffHash.openSource[502] === undefined,
      'Khi bị ẩn nội dung phải đóng openSource của thẻ',
    );

    // Case 4: không còn trong danh sách -> true for both, openSource closed, sourceToggled blocked!
    const sMissing = reviewReducer(s, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [],
      startedSeq: 4,
    });
    expectSafe(
      isReadingWithheld(sMissing, 501),
      'Thẻ STALE_VERSION không còn trong danh sách mới phải là true',
    );
    expectSafe(
      isReadingWithheld(sMissing, 502),
      'Thẻ đang lưu không còn trong danh sách mới phải là true',
    );
    expectSafe(
      sMissing.openSource[501] === undefined && sMissing.openSource[502] === undefined,
      'Không còn trong danh sách phải đóng openSource của cả hai thẻ',
    );
    const toggledWhileWithheld = reviewReducer(sMissing, { type: 'sourceToggled', id: 501 });
    expectSafe(
      toggledWhileWithheld === sMissing && toggledWhileWithheld.openSource[501] === undefined,
      'Đang bị ẩn nội dung thì sourceToggled không được mở lại khung thư gốc',
    );
  });

  it('M29 (reducer): simultaneous saving and cut on A and B preserves cut[B] across every A saveFinished outcome, then old PUT B v2 does not overwrite GET B v1', () => {
    const baseA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const baseB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
    const aV1 = makeReviewedItem(baseA, 1, { tower: true, note: 'A bản 1' });
    const aV2 = makeReviewedItem(baseA, 2, { tower: false, note: 'A bản 2' });
    const bV1 = makeReviewedItem(baseB, 1, { tower: true, note: 'B bản 1' });
    const bV2 = makeReviewedItem(baseB, 2, { tower: false, note: 'B bản 2' });

    const seedBothCut = () => {
      let s = initState();
      s = reviewReducer(s, {
        type: 'intentRequested',
        intent: { kind: 'status', status: 'DONE' },
      });
      s = reviewReducer(s, {
        type: 'listLoaded',
        ownerKey: OWNER,
        view: VIEW,
        items: [aV1, bV1],
        startedSeq: 1,
      });
      s = reviewReducer(s, editFrom(s, aV1, { field: 'tower', value: false }));
      const seqA = s.entries[501]!.seq;
      s = reviewReducer(s, { type: 'saveStarted', id: 501, seq: seqA });

      s = reviewReducer(s, editFrom(s, bV1, { field: 'tower', value: false }));
      const seqB = s.entries[502]!.seq;
      s = reviewReducer(s, { type: 'saveStarted', id: 502, seq: seqB });

      s = reviewReducer(s, { type: 'mailGone', id: 501, seq: 10 });
      s = reviewReducer(s, { type: 'mailGone', id: 502, seq: 11 });
      expectSafeEqual(s.saving, { 501: seqA, 502: seqB }, 'Cả A và B phải cùng đang trong saving');
      expectSafeEqual(
        s.cut,
        {
          501: { seq: seqA, notify: true },
          502: { seq: seqB, notify: true },
        },
        'Cả A và B phải cùng có dấu cut',
      );
      return { state: s, seqA, seqB };
    };

    const errGone = apiError(404, 'NOT_FOUND');
    const errReading = apiError(409, 'EMAIL_READING_CHANGED');
    const errFailed = apiError(500, 'INTERNAL_ERROR');

    const outcomes: Array<{
      outcome: SaveOutcome;
      expectedNotice: { kind: 'error'; error: unknown } | null;
    }> = [
      {
        outcome: { kind: 'succeeded', item: aV2, focus: { kind: 'card', id: 501 } },
        expectedNotice: null,
      },
      {
        outcome: { kind: 'gone', error: errGone },
        expectedNotice: { kind: 'error', error: errGone },
      },
      {
        outcome: { kind: 'readingChanged', error: errReading },
        expectedNotice: { kind: 'error', error: errReading },
      },
      {
        outcome: { kind: 'failed', error: errFailed },
        expectedNotice: { kind: 'error', error: errFailed },
      },
      { outcome: { kind: 'staleVersion' }, expectedNotice: null },
      { outcome: { kind: 'dropped' }, expectedNotice: null },
    ];

    for (const { outcome, expectedNotice } of outcomes) {
      const { state, seqA, seqB } = seedBothCut();
      const afterA = reviewReducer(state, {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id: 501,
        seq: seqA,
        markSeq: 20,
        outcome,
      });

      const expectedAfterA: ReviewState = {
        ...state,
        saving: { 502: seqB },
        cut: { 502: { seq: seqB, notify: true } },
        hidden: { 501: 10, 502: 11 },
        notice: expectedNotice,
      };
      expectSafeEqual(
        afterA,
        expectedAfterA,
        'saveFinished của A phải giữ nguyên saving[B] và cut[B] trong toàn bộ state',
      );

      // Fresh GET confirms B v1 (clears hidden[502]), then old PUT B v2 arrives -> cut[B] MUST block it!
      const afterGetB = reviewReducer(afterA, {
        type: 'listLoaded',
        ownerKey: OWNER,
        view: VIEW,
        items: [bV1],
        startedSeq: 12,
      });
      expectSafe(afterGetB.hidden[502] === undefined, 'GET mới phải gỡ ẩn B');

      const afterOldPutB = reviewReducer(afterGetB, {
        type: 'saveFinished',
        ownerKey: OWNER,
        view: VIEW,
        id: 502,
        seq: seqB,
        markSeq: 21,
        outcome: { kind: 'succeeded', item: bV2, focus: { kind: 'card', id: 502 } },
      });
      const expectedAfterOldPutB: ReviewState = {
        ...afterGetB,
        saving: {},
        cut: {},
      };
      expectSafeEqual(
        afterOldPutB,
        expectedAfterOldPutB,
        'PUT B bản cũ sau khi A kết thúc vẫn phải bị cut[B] chặn, không ghi saved[502]',
      );
      expectSafe(
        visibleReviewCards(afterOldPutB, [bV1])[0]?.review?.version === 1,
        'Thẻ B phải giữ bản GET v1, không bị PUT B cũ bản v2 đè',
      );
    }
  });

  it('A5 (reducer): saveFinished with seq !== cut[id].seq while cut[id] still exists keeps cut[id] intact and takes non-cut branch', () => {
    const baseA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const aV1 = makeReviewedItem(baseA, 1, { tower: true, note: 'A v1' });
    const aV2 = makeReviewedItem(baseA, 2, { tower: false, note: 'A v2' });

    let s = initState();
    s = reviewReducer(s, {
      type: 'intentRequested',
      intent: { kind: 'status', status: 'DONE' },
    });
    s = reviewReducer(s, {
      type: 'listLoaded',
      ownerKey: OWNER,
      view: VIEW,
      items: [aV1],
      startedSeq: 1,
    });
    s = reviewReducer(s, editFrom(s, aV1, { field: 'tower', value: false }));
    const cutSeq = s.entries[501]!.seq;
    s = reviewReducer(s, { type: 'saveStarted', id: 501, seq: cutSeq });
    s = reviewReducer(s, { type: 'mailGone', id: 501, seq: 10 });
    expectSafeEqual(
      s.cut,
      { 501: { seq: cutSeq, notify: true } },
      'Phải có cut[501] gắn với cutSeq',
    );

    // Dispatch saveFinished for id 501 with a DIFFERENT seq (cutSeq + 99) -> MUST NOT match cut!
    const otherSeq = cutSeq + 99;
    const afterDifferentSeq = reviewReducer(s, {
      type: 'saveFinished',
      ownerKey: OWNER,
      view: VIEW,
      id: 501,
      seq: otherSeq,
      markSeq: 25,
      outcome: { kind: 'succeeded', item: aV2, focus: null },
    });
    const expectedAfterDifferentSeq: ReviewState = {
      ...s,
      saved: {
        501: { version: 2, item: aV2 },
      },
    };
    expectSafeEqual(
      afterDifferentSeq,
      expectedAfterDifferentSeq,
      'saveFinished khác seq khi còn cut[501] phải giữ nguyên cut[501] và saving[501], đi nhánh non-cut',
    );
  });
});

describe('readingRevoked', () => {
  const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
  const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
  const listLoaded = (items: EmailReviewItemDto[]): ReviewEvent => ({
    type: 'listLoaded',
    ownerKey: OWNER,
    view: VIEW,
    items,
    startedSeq: 0,
  });

  it('chỉ quên các bản đã xác nhận, mọi phần khác giữ nguyên; danh sách mới xác nhận lại', () => {
    let state = reviewReducer(createInitialReviewState(OWNER, VIEW), listLoaded([itemA, itemB]));
    state = applyEdits(state, itemA, { note: 'nháp A' });
    state = applyEdits(state, itemB, { note: 'nháp B' });
    state = reviewReducer(state, { type: 'saveStarted', id: 502, seq: state.entries[502]!.seq });
    state = { ...state, saved: { 503: { version: 2, item: itemA } } };
    expect([isReadingWithheld(state, 501), isReadingWithheld(state, 502)]).toEqual([false, false]);

    const revoked = reviewReducer(state, { type: 'readingRevoked' });
    expectSafeEqual(
      revoked,
      { ...state, known: {}, isRevoked: true },
      'Chỉ được đổi phần đã xác nhận',
    );
    expect([isReadingWithheld(revoked, 501), isReadingWithheld(revoked, 502)]).toEqual([
      true,
      true,
    ]);

    const reloaded = reviewReducer(revoked, listLoaded([itemA, itemB]));
    expect([isReadingWithheld(reloaded, 501), isReadingWithheld(reloaded, 502)]).toEqual([
      false,
      false,
    ]);
  });

  it('màn đã bị thu hồi thì giữ nguyên state', () => {
    const denied = reviewReducer(createInitialReviewState(OWNER, VIEW), {
      type: 'denied',
      error: apiError(403, 'FORBIDDEN'),
    });
    expect(reviewReducer(denied, { type: 'readingRevoked' }) === denied).toBe(true);
  });
});

describe('một nguồn nội dung duy nhất: bản máy chủ ở lần tải gần nhất', () => {
  const ID = 502;
  const old = makeReviewItem({ id: ID, reading_hash: REVIEW_HASH_2 });
  const older = makeReviewedItem(old, 1, { tower: false, note: 'kiểm lần một' });
  const justSaved = makeReviewedItem(old, 2, { note: 'vừa lưu' });
  const otherHash = (item: EmailReviewItemDto) => ({ ...item, reading_hash: REVIEW_HASH_3 });

  const send = (state: ReviewState, ...events: ReviewEvent[]) =>
    events.reduce(reviewReducer, state);
  const listLoaded = (items: EmailReviewItemDto[]): ReviewEvent => ({
    type: 'listLoaded',
    ownerKey: OWNER,
    view: VIEW,
    items,
    startedSeq: 0,
  });
  const load = (state: ReviewState, items: EmailReviewItemDto[]) => send(state, listLoaded(items));
  const saveFinished = (seq: number, outcome: SaveOutcome): ReviewEvent => ({
    type: 'saveFinished',
    ownerKey: OWNER,
    view: VIEW,
    id: ID,
    seq,
    markSeq: 0,
    outcome,
  });
  const succeeded = (item: EmailReviewItemDto): SaveOutcome => ({
    kind: 'succeeded',
    item,
    focus: null,
  });
  const REVOKED: ReviewEvent = { type: 'readingRevoked' };
  const DONE_TAB: ReviewEvent = {
    type: 'intentRequested',
    intent: { kind: 'status', status: 'DONE' },
  };

  /** So đủ mọi trường, không in dữ liệu thư khi đỏ. */
  const expectCards = (state: ReviewState, items: EmailReviewItemDto[], want: unknown[]) =>
    expectSafeEqual(visibleReviewCards(state, items), want, 'Thẻ phải hiện đúng nội dung');
  const isSame = (actual: unknown, expected: unknown) => actual === expected;

  const DRAFT = {
    correct: fullCorrect({ tower: false }),
    note: 'nháp',
    reading_hash: REVIEW_HASH_2,
  };

  /** Nháp của B dựa trên bản có `version`. */
  function withDraft(version: 0 | 1 | 2) {
    const item = [old, older, justSaved][version]!;
    const state = applyEdits(load(initState(), [item]), item, { note: 'nháp' });
    return { item, state, seq: state.entries[ID]!.seq };
  }

  /** Tab Đã kiểm, B đang lưu trên bản v1. */
  function savingAtDone() {
    const state = applyEdits(load(send(initState(), DONE_TAB), [older]), older, { note: 'nháp' });
    const { seq } = state.entries[ID]!;
    return { state: send(state, { type: 'saveStarted', id: ID, seq }), seq };
  }

  describe('confirmedItem', () => {
    const fresh = moveReviewItem(makeReviewedItem(old, 5, { note: 'của người khác' }));

    it('cùng vân tay: mọi trường lấy từ bản máy chủ, chỉ phần kiểm theo bản truyền vào', () => {
      expectSafeEqual(
        confirmedItem(load(initState(), [fresh]), older),
        { ...fresh, review: older.review },
        'Chỉ review được lấy từ bản truyền vào',
      );
    });

    it('khác vân tay, hoặc không còn trong danh sách: không có nội dung nào được hiện', () => {
      const state = load(initState(), [otherHash(fresh)]);
      const other = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_2 });
      expect([confirmedItem(state, older) === null, confirmedItem(state, other) === null]).toEqual([
        true,
        true,
      ]);
    });

    it('trang chưa tải xong thì dùng bản đang có, trừ khi vừa mất quyền', () => {
      const state = initState();
      expect(isSame(confirmedItem(state, older), older)).toBe(true);
      expect(isSame(confirmedItem({ ...state, isRevoked: true }, older), null)).toBe(true);
    });

    it('vừa mất quyền thì bản cùng vân tay cũng không được hiện', () => {
      const state = { ...load(initState(), [older]), isRevoked: true };
      expect(isSame(confirmedItem(state, older), null)).toBe(true);
    });
  });

  it('cờ mất quyền: hết khi có danh sách mới, đổi người, bị khóa màn, thử lại; các việc khác không đụng tới', () => {
    const revoked = send(withDraft(0).state, REVOKED);
    expect([initState().isRevoked, revoked.isRevoked]).toEqual([false, true]);
    const denied: ReviewEvent = { type: 'denied', error: apiError(403, 'FORBIDDEN') };
    const cases: [ReviewEvent[], boolean][] = [
      [[listLoaded([old])], false],
      [[{ type: 'listLoaded', ownerKey: OWNER, view: 9, items: [old], startedSeq: 0 }], true],
      [[{ type: 'ownerChanged', ownerKey: '6:1', view: 2 }], false],
      [[denied], false],
      [[denied, { type: 'deniedRetry', view: 2 }], false],
      [[{ type: 'pageClamped', page: 3 }], true],
      [[DONE_TAB], true],
      [[DONE_TAB, { type: 'intentCancelled' }], true],
      [[DONE_TAB, { type: 'intentConfirmed' }], true],
      [[{ type: 'draftsDiscarded' }, DONE_TAB], true],
      [[{ type: 'loadLatest', id: ID }], true],
      [[{ type: 'mailGone', id: ID, seq: 4 }], true],
    ];
    expect(cases.map(([events]) => send(revoked, ...events).isRevoked)).toEqual(
      cases.map(([, isRevoked]) => isRevoked),
    );
    // `deniedRetry` tự xóa cờ, không nhờ `denied` đã xóa trước.
    const stuck = { ...send(revoked, denied), isRevoked: true };
    expect(send(stuck, { type: 'deniedRetry', view: 2 }).isRevoked).toBe(false);
  });

  const startSave = (state: ReviewState, seq: number) =>
    send(state, { type: 'saveStarted', id: ID, seq });
  const KEPT = [
    { label: 'đang lưu', version: 0, enter: startSave, reply: moveReviewItem(old), problem: null },
    {
      label: 'đang lưu, bản tới đã được người khác kiểm',
      version: 0,
      enter: startSave,
      reply: moveReviewItem(makeReviewedItem(old, 1)),
      problem: null,
    },
    {
      label: 'đã xung đột',
      version: 0,
      enter: (state: ReviewState, seq: number) =>
        send(startSave(state, seq), saveFinished(seq, { kind: 'staleVersion' })),
      reply: moveReviewItem(makeReviewedItem(old, 1)),
      problem: 'STALE_VERSION',
    },
    {
      label: 'bản tới cũ hơn bản vừa lưu',
      version: 2,
      enter: (state: ReviewState) => ({
        ...state,
        saved: { [ID]: { version: 2, item: justSaved } },
      }),
      reply: moveReviewItem(older),
      problem: null,
    },
    {
      label: 'bản tới có phiên bản khác, vừa thành xung đột',
      version: 1,
      enter: (state: ReviewState) => state,
      reply: moveReviewItem(makeReviewedItem(old, 3, { note: 'của người khác' })),
      problem: 'STALE_VERSION',
    },
  ] as const;

  it.each(KEPT)(
    '$label: hiện nội dung mới, giữ nháp, phiên bản gốc, phần kiểm cũ và trạng thái',
    ({ version, enter, reply, problem }) => {
      const { item, state, seq } = withDraft(version);
      const before = send(enter(state, seq), REVOKED);
      expect(isReadingWithheld(before, ID)).toBe(true);

      const after = load(before, [reply]);
      const entry = after.entries[ID]!;
      expect(isReadingWithheld(after, ID)).toBe(false);
      expectCards(after, [reply], [{ ...reply, review: item.review }]);
      expectSafeEqual(entry.draft, { ...DRAFT, base_version: version }, 'Nháp phải còn nguyên');
      expect([entry.seq, entry.problem]).toEqual([seq, problem]);
      expect(after.saving).toEqual(before.saving);
    },
  );

  it.each(KEPT.filter(({ label }) => label !== 'bản tới có phiên bản khác, vừa thành xung đột'))(
    '$label, bản tới khác vân tay: thẻ vẫn còn, bị che, nháp còn nguyên',
    ({ version, enter, reply }) => {
      const { state, seq } = withDraft(version);
      const fresh = otherHash(reply);
      const after = load(send(enter(state, seq), REVOKED), [fresh]);
      expectExactIdSet(
        visibleReviewCards(after, [fresh]).map(({ email }) => email.id),
        [ID],
        'Nháp còn thì thẻ phải còn',
      );
      expect(isReadingWithheld(after, ID)).toBe(true);
      expectSafeEqual(
        after.entries[ID]!.draft,
        { ...DRAFT, base_version: version },
        'Nháp phải còn nguyên',
      );
    },
  );

  it('đang lưu, có bản mới rồi lệnh lưu lỗi vì bản khác đã được kiểm: xung đột với nội dung mới', () => {
    const { state, seq } = withDraft(0);
    const reply = moveReviewItem(makeReviewedItem(old, 1));
    const failed = send(
      startSave(state, seq),
      listLoaded([reply]),
      saveFinished(seq, { kind: 'failed', error: apiError(500, 'INTERNAL_ERROR') }),
    );
    const entry = failed.entries[ID]!;
    expect([entry.problem, entry.pending === null]).toEqual(['STALE_VERSION', true]);
    expectCards(failed, [reply], [{ ...reply, review: null }]);
  });

  describe('lệnh lưu trả về sau khi mất quyền, thân trả lời còn nội dung cũ', () => {
    it.each([
      { label: 'danh sách mới về trước lệnh lưu', isListFirst: true },
      { label: 'lệnh lưu về trước danh sách mới', isListFirst: false },
    ])('$label: hiện nội dung mới với phần kiểm vừa lưu', ({ isListFirst }) => {
      const { state, seq } = savingAtDone();
      const reply = moveReviewItem(older);
      const [list, put] = [listLoaded([reply]), saveFinished(seq, succeeded(justSaved))];
      const first = send(state, REVOKED, isListFirst ? list : put);
      expectCards(
        first,
        isListFirst ? [reply] : [],
        isListFirst ? [{ ...reply, review: older.review }] : [],
      );
      const after = send(first, isListFirst ? put : list);
      expectCards(after, [reply], [{ ...reply, review: justSaved.review }]);
      expect(Object.keys(after.entries)).toEqual([]);
    });

    it('danh sách mới khác vân tay: không hiện gì tới khi có bản mới hơn', () => {
      const { state, seq } = savingAtDone();
      const reply = otherHash(moveReviewItem(older));
      const after = send(
        state,
        REVOKED,
        listLoaded([reply]),
        saveFinished(seq, succeeded(justSaved)),
      );
      expectCards(after, [reply], []);
      expect(after.saved[ID]?.version).toBe(2);
      const fresh = otherHash(moveReviewItem(justSaved));
      expectCards(load(after, [fresh]), [fresh], [fresh]);
    });

    it('nháp đã bỏ trước khi lệnh lưu xong: chỉ hiện sau khi có danh sách mới', () => {
      const { state, seq } = savingAtDone();
      const after = send(
        state,
        { type: 'draftsDiscarded' },
        REVOKED,
        saveFinished(seq, succeeded(justSaved)),
      );
      // Danh sách cũ còn trên màn trong nhịp thu hồi: bản vừa lưu vẫn không được lộ ra.
      expectCards(after, [older], []);
      const reply = moveReviewItem(older);
      expectCards(load(after, [reply]), [reply], [{ ...reply, review: justSaved.review }]);
    });
  });

  it('vừa lưu v2 rồi có nháp mới, mất quyền, danh sách trả v1 khác vân tay: thẻ còn, bị che, nháp còn, bỏ nháp thì hết', () => {
    const { state: saving, seq } = savingAtDone();
    const saved = send(saving, saveFinished(seq, succeeded(justSaved)));
    const [card] = visibleReviewCards(saved, [older]);
    const drafted = send(saved, editFrom(saved, card!, { field: 'contact', value: false }));
    const reply = otherHash(moveReviewItem(older));
    const after = send(drafted, REVOKED, listLoaded([reply]));
    expectExactIdSet(
      visibleReviewCards(after, [reply]).map(({ email }) => email.id),
      [ID],
      'Nháp còn thì thẻ phải còn',
    );
    expect(isReadingWithheld(after, ID)).toBe(true);
    expect([after.entries[ID]?.draft.base_version, after.entries[ID]?.draft.correct]).toEqual([
      2,
      fullCorrect({ contact: false }),
    ]);
    const asked = send(after, { type: 'intentRequested', intent: { kind: 'page', page: 2 } });
    expect(asked.intent).toEqual({ kind: 'page', page: 2 });
    expect(Object.keys(send(asked, { type: 'intentConfirmed' }).entries)).toEqual([]);
  });

  it.each([
    { label: 'đang lưu', isStale: false },
    { label: 'xung đột', isStale: true },
  ])('mất quyền rồi đổi trang trước khi danh sách mới về, B $label: vẫn bị che', ({ isStale }) => {
    const { state, seq } = withDraft(0);
    const kept = startSave(state, seq);
    const after = send(
      isStale ? send(kept, saveFinished(seq, { kind: 'staleVersion' })) : kept,
      REVOKED,
      { type: 'pageClamped', page: 3 },
    );
    expect([after.known === null, isReadingWithheld(after, ID)]).toEqual([true, true]);
    expect(visibleReviewCards(after, []).length).toBe(1);
  });

  it('thư vừa mất: bộ nhớ không còn bản thư đó, thư khác giữ nguyên; chưa tải lần nào thì vẫn trống', () => {
    const gone = { type: 'mailGone', id: ID, seq: 9 } as const;
    const other = makeReviewItem({ id: 501 });
    const after = send(load(initState(), [old, other]), gone);
    expect(Object.keys(after.known ?? {})).toEqual(['501']);
    expectSafeEqual(after.known?.[501], other, 'Bản của thư khác phải giữ nguyên');
    expect(send(initState(), gone).known === null).toBe(true);
  });

  it('thẻ dựng trước đó của bản vừa lưu, nay khác vân tay với danh sách: không tạo được nháp', () => {
    const { state, seq } = savingAtDone();
    const saved = send(state, saveFinished(seq, succeeded(justSaved)));
    const late = editFrom(saved, justSaved, { field: 'contact', value: false });
    expect(Object.keys(send(saved, late).entries)).toEqual(['502']);
    const changed = load(saved, [otherHash(older)]);
    expect(isSame(send(changed, late), changed)).toBe(true);
    const revoked = send(saved, REVOKED);
    expect(isSame(send(revoked, late), revoked)).toBe(true);
  });

  it('thẻ được giữ khi danh sách tạm trống mà chưa mất quyền: vẫn là bản máy chủ mới nhất', () => {
    const { state, seq } = withDraft(0);
    const reply = moveReviewItem(old);
    const after = load(startSave(state, seq), [reply]);
    expectCards(after, [], [{ ...reply, review: null }]);
  });

  it('dấu vừa lưu không giữ bản nào thì vẫn không giữ, thẻ chờ bản mới', () => {
    const reply = moveReviewItem(older);
    const state = { ...load(initState(), [older]), saved: { [ID]: { version: 2, item: null } } };
    const after = load(state, [reply]);
    expect([after.saved[ID]?.version, after.saved[ID]?.item === null]).toEqual([2, true]);
    expectCards(after, [reply], []);
  });

  it('mọi thứ tự bốn sự kiện: còn nháp thì có đúng một thẻ, thẻ không bị che thì đúng nội dung vừa xác nhận', () => {
    /** Bản máy chủ, mỗi lần tải một trạm riêng để nhận ra bản cũ. */
    const served = (version: 1 | 2, hash: string, load: number): EmailReviewItemDto => {
      const moved = moveReviewItem({ ...makeReviewedItem(old, version), reading_hash: hash });
      const equipment = {
        ...MOVED_EQUIPMENT,
        equipment_type: `LOAI-${load}`,
        station: { id: 10 + load, name: `Trạm ${load}` },
      };
      return {
        ...moved,
        email: { ...moved.email, equipment },
        reading: { ...moved.reading, equipment },
      };
    };
    interface Run {
      state: ReviewState;
      /** Danh sách đang có trên màn. */
      items: EmailReviewItemDto[];
      /** Bản máy chủ được phép hiện. null: chưa có, hoặc vừa mất quyền. */
      confirmed: EmailReviewItemDto | null;
      isRevoked: boolean;
      loads: number;
    }
    const seqOf = ({ state }: Run) => state.saving[ID];
    const list =
      (version: 1 | 2, hash: string) =>
      (run: Run): Run => {
        const item = served(version, hash, run.loads + 1);
        return {
          state: load(run.state, [item]),
          items: [item],
          confirmed: item,
          isRevoked: false,
          loads: run.loads + 1,
        };
      };
    const finish =
      (outcome: SaveOutcome) =>
      (run: Run): Run | null => {
        const seq = seqOf(run);
        return seq === undefined
          ? null
          : { ...run, state: send(run.state, saveFinished(seq, outcome)) };
      };
    const error = apiError(500, 'INTERNAL_ERROR');
    /** Trả null khi sự kiện không thể xảy ra ở trạng thái đó. */
    const steps: Record<string, (run: Run) => Run | null> = {
      edited: (run) => {
        const [card] = visibleReviewCards(run.state, run.items);
        if (card === undefined || seqOf(run) !== undefined) return null;
        const value = run.state.entries[ID]?.draft.correct.contact === false;
        const edit = editFrom(run.state, card, { field: 'contact', value });
        return { ...run, state: send(run.state, edit) };
      },
      saveStarted: (run) => {
        const entry = run.state.entries[ID];
        return entry === undefined || entry.problem === 'STALE_VERSION' || seqOf(run) !== undefined
          ? null
          : { ...run, state: startSave(run.state, entry.seq) };
      },
      readingRevoked: (run) => ({
        ...run,
        state: send(run.state, REVOKED),
        items: [],
        confirmed: null,
        isRevoked: true,
      }),
      'listLoaded v1 cùng vân tay': list(1, REVIEW_HASH_2),
      'listLoaded v2 cùng vân tay': list(2, REVIEW_HASH_2),
      'listLoaded v1 khác vân tay': list(1, REVIEW_HASH_3),
      'listLoaded v2 khác vân tay': list(2, REVIEW_HASH_3),
      succeeded: finish(succeeded(justSaved)),
      staleVersion: finish({ kind: 'staleVersion' }),
      readingChanged: finish({ kind: 'readingChanged', error }),
      gone: finish({ kind: 'gone', error }),
      failed: finish({ kind: 'failed', error }),
      dropped: finish({ kind: 'dropped' }),
      pageClamped: (run) => ({
        ...run,
        state: send(run.state, { type: 'pageClamped', page: run.state.applied.page + 1 }),
        items: [],
        confirmed: null,
      }),
    };
    const isReviewless = (a: EmailReviewItemDto, b: EmailReviewItemDto) =>
      JSON.stringify({ ...a, review: null }) === JSON.stringify({ ...b, review: null });

    let checked = 0;
    // Đường đi chỉ gồm tên bước, không có nội dung thư.
    const broken = {
      'còn nháp mà không có đúng một thẻ': [] as string[],
      'hai thẻ của một thư': [] as string[],
      'vừa mất quyền mà không che': [] as string[],
      'không hiện bản vừa xác nhận': [] as string[],
    };
    const must = (isOk: boolean, rule: keyof typeof broken, path: string) => {
      if (!isOk && broken[rule].length < 3) broken[rule].push(path);
    };
    const check = ({ state, items, confirmed, isRevoked }: Run, path: string) => {
      checked += 1;
      const cards = visibleReviewCards(state, items);
      const hasDraft = state.entries[ID] !== undefined;
      if (hasDraft && items.length > 0 && state.hidden[ID] === undefined) {
        must(cards.length === 1, 'còn nháp mà không có đúng một thẻ', path);
      }
      must(cards.length <= 1, 'hai thẻ của một thư', path);
      if (cards.length === 0 || isReadingWithheld(state, ID)) return;
      must(!isRevoked, 'vừa mất quyền mà không che', path);
      if (confirmed !== null) {
        must(isReviewless(cards[0]!, confirmed), 'không hiện bản vừa xác nhận', path);
      }
    };
    const walk = (run: Run, path: string, depth: number) => {
      for (const [name, step] of Object.entries(steps)) {
        const next = step(run);
        if (next === null) continue;
        const nextPath = `${path} → ${name}`;
        check(next, nextPath);
        if (depth > 1) walk(next, nextPath, depth - 1);
      }
    };
    const first = served(1, REVIEW_HASH_2, 0);
    const draftIn = (start: ReviewState) =>
      applyEdits(load(start, [first]), first, { note: 'nháp' });
    const drafted = draftIn(send(initState(), DONE_TAB));
    const { seq } = drafted.entries[ID]!;
    const saving = startSave(drafted, seq);
    const starts = {
      'Chưa kiểm, có nháp': draftIn(initState()),
      'Đã kiểm, có nháp': draftIn(send(initState(), DONE_TAB)),
      'Đã kiểm, vừa lưu': send(saving, saveFinished(seq, succeeded(justSaved))),
    };
    for (const [name, state] of Object.entries(starts)) {
      walk({ state, items: [first], confirmed: first, isRevoked: false, loads: 0 }, name, 4);
    }
    expect(broken).toEqual({
      'còn nháp mà không có đúng một thẻ': [],
      'hai thẻ của một thư': [],
      'vừa mất quyền mà không che': [],
      'không hiện bản vừa xác nhận': [],
    });
    expect(checked).toBeGreaterThan(10_000);
  });
});
