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

function makeDraftFor(item: EmailReviewItemDto, tower = false) {
  const base = reviewDraftFrom(item);
  return {
    ...base,
    correct: fullCorrect({ tower }),
  };
}

function makeReviewedItem(
  item: EmailReviewItemDto,
  version: number,
  overrides: { stale?: boolean; reading_hash?: string; tower?: boolean } = {},
): EmailReviewItemDto {
  return {
    ...item,
    reading_hash: overrides.reading_hash ?? item.reading_hash,
    review: {
      version,
      stale: overrides.stale ?? false,
      correct: fullCorrect({ tower: overrides.tower ?? true }),
      note: null,
      reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
      reviewed_at: '2026-12-29T10:00:00+07:00',
    },
  };
}

function initState(): ReviewState {
  return createInitialReviewState(OWNER, VIEW, new Date('2026-12-29T10:00:00+07:00'));
}

describe('reviewReducer (pure state machine)', () => {
  it('T05-24 (4x4 matrix): GET during save x PUT finish never leaves invisible draft or hash mismatch, and keeps B intact', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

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
        // Edit both A and B.
        state = reviewReducer(state, {
          type: 'edited',
          item: itemA,
          draft: makeDraftFor(itemA, false),
        });
        const seqA = state.entries[501]!.seq;
        state = reviewReducer(state, {
          type: 'edited',
          item: itemB,
          draft: makeDraftFor(itemB, true),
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

        // While A is saving: A is ALWAYS visible with its snapshot H1, matching its draft hash!
        const duringCards = visibleReviewCards(state, pCase.reloadItems);
        const cardADuring = duringCards.find((c) => c.email.id === 501);
        expectSafe(
          cardADuring !== undefined && cardADuring.reading_hash === REVIEW_HASH_1,
          `[${pCase.name}/${oCase.name}] Trong lúc lưu, thẻ A phải hiện đúng bản chụp H1`,
        );
        expectSafe(
          state.entries[501]?.draft.reading_hash === REVIEW_HASH_1,
          `[${pCase.name}/${oCase.name}] Nháp A phải giữ H1 trong lúc lưu`,
        );
        expectSafe(
          state.entries[502]?.seq === seqB,
          `[${pCase.name}/${oCase.name}] Nháp B phải còn nguyên trong lúc lưu A`,
        );

        // Now PUT A finishes.
        state = reviewReducer(state, {
          type: 'saveFinished',
          ownerKey: OWNER,
          view: VIEW,
          id: 501,
          seq: seqA,
          outcome: oCase.outcome,
        });

        expectSafe(
          state.saving[501] === undefined,
          `[${pCase.name}/${oCase.name}] Sau khi lưu xong phải nhả cờ saving[A]`,
        );
        expectSafe(
          state.entries[502]?.seq === seqB,
          `[${pCase.name}/${oCase.name}] Nháp B không được bị ảnh hưởng khi PUT A kết thúc`,
        );

        const afterCards = visibleReviewCards(state, pCase.reloadItems);
        const cardAAfter = afterCards.find((c) => c.email.id === 501);
        const entryAAfter = state.entries[501];

        // Invariant 1: no invisible orphan draft!
        if (entryAAfter !== undefined) {
          expectSafe(
            cardAAfter !== undefined,
            `[${pCase.name}/${oCase.name}] Không được tồn tại nháp vô hình cho A`,
          );
          // Invariant 2: displayed card and draft ALWAYS share the same reading_hash!
          expectSafe(
            cardAAfter!.reading_hash === entryAAfter.draft.reading_hash,
            `[${pCase.name}/${oCase.name}] Bản đang nhìn và đáp án phải luôn cùng reading_hash`,
          );
        }

        if (oCase.name === 'succeeded') {
          expectSafe(entryAAfter === undefined, `[${pCase.name}/succeeded] Nháp A phải được xóa`);
          expectSafeEqual(
            state.saved[501],
            { version: 1, item: null },
            `[${pCase.name}/succeeded] Trên TODO chỉ lưu số phiên bản, không giữ DTO`,
          );
        } else if (oCase.name === 'staleVersion') {
          expectSafe(
            entryAAfter?.problem === 'STALE_VERSION' && entryAAfter.pending === null,
            `[${pCase.name}/staleVersion] Phải vào STALE_VERSION và xóa pending`,
          );
          expectSafe(
            cardAAfter?.reading_hash === REVIEW_HASH_1,
            `[${pCase.name}/staleVersion] Phải ghim bản chụp H1`,
          );
        } else {
          // network or 429
          if (pCase.name === 'missing') {
            expectSafe(entryAAfter === undefined, `[missing/${oCase.name}] Nháp A phải bị bỏ`);
            expectSafeEqual(
              state.notice,
              { kind: 'removedFromPage' },
              `[missing/${oCase.name}] Chỉ hiện câu báo removedFromPage của reconcile`,
            );
          } else if (pCase.name === 'hashChanged') {
            expectSafe(entryAAfter === undefined, `[hashChanged/${oCase.name}] Nháp A phải bị bỏ`);
            expectSafeEqual(
              state.notice,
              { kind: 'readingChanged' },
              `[hashChanged/${oCase.name}] Chỉ hiện câu báo readingChanged của reconcile`,
            );
            expectSafe(
              cardAAfter?.reading_hash === REVIEW_HASH_3,
              `[hashChanged/${oCase.name}] Thẻ A phải chuyển sang bản H3 sạch`,
            );
          } else if (pCase.name === 'versionChanged') {
            expectSafe(
              entryAAfter?.problem === 'STALE_VERSION' && entryAAfter.pending === null,
              `[versionChanged/${oCase.name}] Chỉ khác version phải chuyển STALE_VERSION`,
            );
            expectSafe(
              cardAAfter?.reading_hash === REVIEW_HASH_1,
              `[versionChanged/${oCase.name}] Phải giữ bản chụp H1 khi xung đột`,
            );
          } else {
            expectSafe(
              entryAAfter !== undefined &&
                entryAAfter.problem !== null &&
                entryAAfter.problem !== 'STALE_VERSION' &&
                'error' in entryAAfter.problem &&
                entryAAfter.pending === null,
              `[unchanged/${oCase.name}] Bản không đổi phải giữ nháp kèm lỗi trên thẻ`,
            );
          }
        }
      }
    }
  });

  it('T05-23a/b: hidden hides 404/422 immediately regardless of list reference, handles interleaved 404s, discarded draft, and clears on listLoaded', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
    const itemC = makeReviewItem({ id: 503, reading_hash: REVIEW_HASH_3 });

    let state = initState();
    state = reviewReducer(state, { type: 'edited', item: itemA, draft: makeDraftFor(itemA) });
    state = reviewReducer(state, { type: 'edited', item: itemB, draft: makeDraftFor(itemB) });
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
    s1 = reviewReducer(s1, { type: 'edited', item: itemA, draft: makeDraftFor(itemA) });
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
    s2 = reviewReducer(s2, { type: 'edited', item: itemA, draft: makeDraftFor(itemA) });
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
    s3 = reviewReducer(s3, { type: 'edited', item: itemA, draft: makeDraftFor(itemA) });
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
      state = reviewReducer(state, { type: 'edited', item, draft: makeDraftFor(item) });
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
      item: doneV1,
      draft: makeDraftFor(doneV1, false),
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

  it('T05-28: after discarding draft A and creating draft B on new filter, late PUT A outcomes do not affect B/focus/notice, while 403 wipes all', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    const lateOutcomes: SaveOutcome[] = [
      { kind: 'succeeded', item: makeReviewedItem(itemA, 1), focus: { kind: 'card', id: 999 } },
      { kind: 'staleVersion' },
      { kind: 'gone', error: apiError(404, 'NOT_FOUND') },
      { kind: 'failed', error: apiError(429, 'RATE_LIMITED') },
    ];

    for (const outcome of lateOutcomes) {
      let state = initState();
      state = reviewReducer(state, { type: 'edited', item: itemA, draft: makeDraftFor(itemA) });
      const seqA = state.entries[501]!.seq;
      state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seqA });

      // Discard A and change filter (status -> STALE), then create draft B.
      state = reviewReducer(state, {
        type: 'intentRequested',
        intent: { kind: 'status', status: 'STALE' },
      });
      state = reviewReducer(state, { type: 'intentConfirmed' });
      state = reviewReducer(state, { type: 'edited', item: itemB, draft: makeDraftFor(itemB) });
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

      expectSafe(state.saving[501] === undefined, `[${outcome.kind}] Phải gỡ saving[A]`);
      expectSafe(state.entries[502]?.seq === seqB, `[${outcome.kind}] Nháp B phải còn nguyên`);
      expectSafe(state.focus === null, `[${outcome.kind}] Không được đổi tiêu điểm`);
      expectSafe(state.notice === null, `[${outcome.kind}] Không được hiện câu báo`);
    }

    // Now denied arrives regardless of seq -> wipes everything including B!
    let deniedState = initState();
    deniedState = reviewReducer(deniedState, {
      type: 'edited',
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

  it('edited ignores changes while saving or in STALE_VERSION, drops when reverted to base, and increments nextSeq purely', () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    let state = initState();
    const startSeq = state.nextSeq;

    state = reviewReducer(state, {
      type: 'edited',
      item: itemA,
      draft: makeDraftFor(itemA, false),
    });
    expect(state.nextSeq).toBe(startSeq + 1);
    expect(state.entries[501]?.seq).toBe(startSeq);

    // Reverting to base removes draft without bumping nextSeq.
    state = reviewReducer(state, { type: 'edited', item: itemA, draft: reviewDraftFrom(itemA) });
    expect(state.entries[501]).toBeUndefined();
    expect(state.nextSeq).toBe(startSeq + 1);

    // Editing while saving is ignored.
    state = reviewReducer(state, {
      type: 'edited',
      item: itemA,
      draft: makeDraftFor(itemA, false),
    });
    const seq1 = state.entries[501]!.seq;
    state = reviewReducer(state, { type: 'saveStarted', id: 501, seq: seq1 });
    const blockedWhileSaving = reviewReducer(state, {
      type: 'edited',
      item: itemA,
      draft: makeDraftFor(itemA, true),
    });
    expect(blockedWhileSaving).toBe(state);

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
      item: itemA,
      draft: makeDraftFor(itemA, true),
    });
    expect(blockedWhileConflict).toBe(state);
  });
});
