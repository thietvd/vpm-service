import type { ApiRequestError } from '@vpm/api-client';
import {
  REVIEW_FIELDS,
  type EmailReviewItemDto,
  type ReviewField,
  type ReviewLine,
  type ReviewStatus,
} from '@vpm/shared';
import {
  defaultReviewPeriod,
  isSameReviewDraft,
  reviewDraftFrom,
  type ReviewDraft,
} from './review-draft';

export type ReviewProblem =
  null | 'STALE_VERSION' | { missing: ReviewField[] } | { error: unknown };

export interface AppliedView {
  line: ReviewLine;
  from: string;
  to: string;
  status: ReviewStatus;
  page: number;
}

export type PageNotice =
  { kind: 'readingChanged' } | { kind: 'removedFromPage' } | { kind: 'error'; error: unknown };

export type PendingIntent =
  | { kind: 'line'; line: ReviewLine }
  | { kind: 'dates'; from: string; to: string }
  | { kind: 'status'; status: ReviewStatus }
  | { kind: 'page'; page: number };

export type FocusTarget = { kind: 'card'; id: number } | { kind: 'tab'; status: ReviewStatus };

export interface ReviewEntry {
  seq: number;
  item: EmailReviewItemDto;
  draft: ReviewDraft;
  problem: ReviewProblem;
  /** Bản tới trong lúc đang lưu, chưa xử lý. `{ item: null }`: thư không còn trong trang. */
  pending: { item: EmailReviewItemDto | null } | null;
}

export interface SavedMark {
  version: number;
  item: EmailReviewItemDto | null;
}

export interface CutMark {
  seq: number;
  notify: boolean;
}

export interface ReviewState {
  ownerKey: string;
  view: number;
  nextSeq: number;
  denied: ApiRequestError | null;
  applied: AppliedView;
  dateDraft: { from: string; to: string };
  /** Bản đọc của từng thư ở lần tải thành công gần nhất của trang đang xem. null: trang này chưa tải xong lần nào. */
  known: Record<number, { reading_hash: string; version: number }> | null;
  entries: Record<number, ReviewEntry>;
  saving: Record<number, number>;
  /** Lượt lưu đang gửi nhưng thư vừa nhận `mailGone`; dùng để xử lý khi `saveFinished` về. */
  cut: Record<number, CutMark>;
  saved: Record<number, SavedMark>;
  hidden: Record<number, number>;
  /** Số lần thư bị báo mất, dùng làm phần khóa dựng lại thẻ khi thư quay lại sau 404/422. */
  goneGen: Record<number, number>;
  missing: Record<number, ReviewField[]>;
  openSource: Record<number, true>;
  intent: PendingIntent | null;
  notice: PageNotice | null;
  focus: FocusTarget | null;
}

export type ReviewEdit =
  { field: ReviewField; value: boolean } | { note: string } | { allCorrect: true };

export type SaveOutcome =
  | { kind: 'succeeded'; item: EmailReviewItemDto; focus: FocusTarget | null }
  | { kind: 'staleVersion' }
  | { kind: 'readingChanged'; error: unknown }
  | { kind: 'gone'; error: unknown }
  | { kind: 'failed'; error: unknown }
  | { kind: 'dropped' };

export type ReviewEvent =
  | { type: 'ownerChanged'; ownerKey: string; view: number }
  | {
      type: 'listLoaded';
      ownerKey: string;
      view: number;
      items: readonly EmailReviewItemDto[];
      startedSeq: number;
    }
  | {
      type: 'edited';
      ownerKey: string;
      view: number;
      applied: AppliedView;
      item: EmailReviewItemDto;
      edit: ReviewEdit;
    }
  | { type: 'saveBlocked'; id: number; missing: ReviewField[] }
  | { type: 'saveStarted'; id: number; seq: number }
  | {
      type: 'saveFinished';
      ownerKey: string;
      view: number;
      id: number;
      seq: number;
      markSeq: number;
      outcome: SaveOutcome;
    }
  | { type: 'loadLatest'; id: number }
  | { type: 'intentRequested'; intent: PendingIntent }
  | { type: 'intentCancelled' }
  | { type: 'intentConfirmed' }
  | { type: 'draftsDiscarded' }
  | { type: 'dateTyped'; from: string; to: string }
  | { type: 'pageClamped'; page: number }
  | { type: 'sourceToggled'; id: number }
  | { type: 'noticeClosed' }
  | { type: 'focusDone' }
  | { type: 'sessionNotReady' }
  | { type: 'denied'; error: ApiRequestError }
  | { type: 'mailGone'; id: number; seq: number }
  /** Mất quyền xem thư nói chung: giữ nháp, che mọi nội dung tới khi danh sách mới xác nhận lại. */
  | { type: 'readingRevoked' }
  | { type: 'deniedRetry'; view: number };

export function createInitialReviewState(ownerKey: string, view: number, now?: Date): ReviewState {
  const period = defaultReviewPeriod(now);
  return {
    ownerKey,
    view,
    nextSeq: 1,
    denied: null,
    applied: {
      line: 'CRS',
      from: period.from,
      to: period.to,
      status: 'TODO',
      page: 1,
    },
    dateDraft: { from: period.from, to: period.to },
    known: null,
    entries: {},
    saving: {},
    cut: {},
    saved: {},
    hidden: {},
    goneGen: {},
    missing: {},
    openSource: {},
    intent: null,
    notice: null,
    focus: null,
  };
}

function omitKey<T>(record: Record<number, T>, key: number): Record<number, T> {
  if (!(key in record)) {
    return record;
  }
  const next = { ...record };
  delete next[key];
  return next;
}

function stripSavedItems(saved: Record<number, SavedMark>): Record<number, SavedMark> {
  let changed = false;
  const next: Record<number, SavedMark> = {};
  for (const [idStr, mark] of Object.entries(saved)) {
    if (mark.item !== null) {
      changed = true;
      next[Number(idStr)] = { version: mark.version, item: null };
    } else {
      next[Number(idStr)] = mark;
    }
  }
  return changed ? next : saved;
}

function cancelIntent(state: ReviewState): ReviewState {
  if (state.intent === null) {
    return state;
  }
  const dateDraft =
    state.intent.kind === 'dates'
      ? { from: state.applied.from, to: state.applied.to }
      : state.dateDraft;
  return { ...state, intent: null, dateDraft };
}

function finalize(state: ReviewState): ReviewState {
  if (state.intent !== null && Object.keys(state.entries).length === 0) {
    return cancelIntent(state);
  }
  return state;
}

/**
 * Bản để hiển thị của thẻ đang được giữ. `reading_hash` không gồm trạm, tiêu đề hay giờ nhận, nên cùng
 * vân tay vẫn có thể khác nội dung: chỉ bản máy chủ vừa trả mới được hiện. `review` giữ bản cũ vì nháp
 * dựa trên phiên bản đó. Khác vân tay thì giữ nguyên, thẻ đang bị che theo `isReadingWithheld`.
 */
export function withConfirmedReading(
  item: EmailReviewItemDto,
  incoming: EmailReviewItemDto,
): EmailReviewItemDto {
  return item.reading_hash === incoming.reading_hash ? { ...incoming, review: item.review } : item;
}

type ReconcileResult =
  | { kept: true; entry: ReviewEntry }
  | { kept: false; notice: { kind: 'removedFromPage' } | { kind: 'readingChanged' } };

function reconcile(entry: ReviewEntry, item: EmailReviewItemDto | null): ReconcileResult {
  if (item === null) {
    return { kept: false, notice: { kind: 'removedFromPage' } };
  }
  if (item.reading_hash !== entry.draft.reading_hash) {
    return { kept: false, notice: { kind: 'readingChanged' } };
  }
  if ((item.review?.version ?? 0) !== entry.draft.base_version) {
    return {
      kept: true,
      entry: {
        ...entry,
        item: withConfirmedReading(entry.item, item),
        problem: 'STALE_VERSION',
        pending: null,
      },
    };
  }
  return {
    kept: true,
    entry: { ...entry, item, pending: null },
  };
}

function applyIntentToState(
  state: ReviewState,
  intent: PendingIntent,
  clearDrafts: boolean,
): ReviewState {
  let nextApplied = state.applied;
  let nextDateDraft = state.dateDraft;
  switch (intent.kind) {
    case 'line':
      nextApplied = { ...state.applied, line: intent.line, page: 1 };
      break;
    case 'dates':
      nextApplied = { ...state.applied, from: intent.from, to: intent.to, page: 1 };
      nextDateDraft = { from: intent.from, to: intent.to };
      break;
    case 'status':
      nextApplied = { ...state.applied, status: intent.status, page: 1 };
      break;
    case 'page':
      nextApplied = { ...state.applied, page: intent.page };
      break;
  }
  return {
    ...state,
    applied: nextApplied,
    dateDraft: nextDateDraft,
    known: null,
    entries: clearDrafts ? {} : state.entries,
    saved: stripSavedItems(state.saved),
    missing: {},
    openSource: {},
    intent: null,
    notice: null,
  };
}

function resetScreenState(
  state: ReviewState,
  overrides: { ownerKey?: string; view?: number; denied: ApiRequestError | null },
): ReviewState {
  return {
    ownerKey: overrides.ownerKey ?? state.ownerKey,
    view: overrides.view ?? state.view,
    nextSeq: state.nextSeq,
    denied: overrides.denied,
    applied: state.applied,
    dateDraft: { from: state.applied.from, to: state.applied.to },
    known: null,
    entries: {},
    saving: {},
    cut: {},
    saved: {},
    hidden: {},
    goneGen: {},
    missing: {},
    openSource: {},
    intent: null,
    notice: null,
    focus: null,
  };
}

function applyReviewEdit(draft: ReviewDraft, edit: ReviewEdit): ReviewDraft {
  if ('allCorrect' in edit) {
    const correct = Object.fromEntries(REVIEW_FIELDS.map((field) => [field, true])) as Record<
      ReviewField,
      boolean
    >;
    return { ...draft, correct };
  }
  if ('note' in edit) {
    return { ...draft, note: edit.note };
  }
  return { ...draft, correct: { ...draft.correct, [edit.field]: edit.value } };
}

function reduceEvent(state: ReviewState, event: ReviewEvent): ReviewState {
  if (
    state.denied !== null &&
    event.type !== 'ownerChanged' &&
    event.type !== 'denied' &&
    event.type !== 'deniedRetry'
  ) {
    return state;
  }

  switch (event.type) {
    case 'ownerChanged':
      return resetScreenState(state, {
        ownerKey: event.ownerKey,
        view: event.view,
        denied: null,
      });

    case 'denied':
      return resetScreenState(state, { denied: event.error });

    case 'deniedRetry':
      return {
        ...state,
        view: event.view,
        known: null,
        denied: null,
      };

    case 'mailGone': {
      const { id, seq } = event;
      const savingSeq = state.saving[id];
      const nextCut =
        savingSeq !== undefined
          ? {
              ...state.cut,
              [id]:
                state.cut[id]?.seq === savingSeq
                  ? state.cut[id]
                  : { seq: savingSeq, notify: state.entries[id]?.seq === savingSeq },
            }
          : state.cut;
      return {
        ...state,
        hidden: { ...state.hidden, [id]: seq },
        goneGen: { ...state.goneGen, [id]: (state.goneGen[id] ?? 0) + 1 },
        cut: nextCut,
        saved: omitKey(state.saved, id),
        openSource: omitKey(state.openSource, id),
        missing: omitKey(state.missing, id),
        entries: omitKey(state.entries, id),
      };
    }

    case 'readingRevoked':
      return { ...state, known: {} };

    case 'listLoaded': {
      if (event.ownerKey !== state.ownerKey || event.view !== state.view) {
        return state;
      }

      let nextHidden = state.hidden;
      const incomingById = new Map<number, EmailReviewItemDto>();
      const nextKnown: Record<number, { reading_hash: string; version: number }> = {};
      for (const item of event.items) {
        const id = item.email.id;
        const hiddenSeq = nextHidden[id];
        if (hiddenSeq !== undefined) {
          if (event.startedSeq >= hiddenSeq) {
            nextHidden = omitKey(nextHidden, id);
          } else {
            continue;
          }
        }
        incomingById.set(id, item);
        nextKnown[id] = {
          reading_hash: item.reading_hash,
          version: item.review?.version ?? 0,
        };
      }

      let nextSaved = state.saved;
      for (const item of incomingById.values()) {
        const id = item.email.id;
        const mark = nextSaved[id];
        if (mark === undefined) {
          continue;
        }
        if ((item.review?.version ?? 0) >= mark.version) {
          nextSaved = omitKey(nextSaved, id);
        } else if (mark.item !== null) {
          // Khác vân tay thì bản vừa lưu không còn được xác nhận: thẻ chờ bản mới hơn.
          const isConfirmed = mark.item.reading_hash === item.reading_hash;
          nextSaved = {
            ...nextSaved,
            [id]: { ...mark, item: isConfirmed ? withConfirmedReading(mark.item, item) : null },
          };
        }
      }

      const nextEntries: Record<number, ReviewEntry> = {};
      let nextNotice = state.notice;

      for (const [idStr, entry] of Object.entries(state.entries)) {
        const id = Number(idStr);
        const incoming = incomingById.get(id);
        const savedMark = nextSaved[id];
        const confirmed: ReviewEntry =
          incoming === undefined
            ? entry
            : { ...entry, item: withConfirmedReading(entry.item, incoming) };

        // Incoming version older than what we just saved is stale: never reconcile against it.
        if (
          incoming !== undefined &&
          savedMark !== undefined &&
          (incoming.review?.version ?? 0) < savedMark.version
        ) {
          nextEntries[id] = confirmed;
          continue;
        }

        if (state.saving[id] !== undefined) {
          nextEntries[id] = { ...confirmed, pending: { item: incoming ?? null } };
          continue;
        }

        if (entry.problem === 'STALE_VERSION') {
          nextEntries[id] = confirmed;
          continue;
        }

        const reconciled = reconcile(entry, incoming ?? null);
        if (reconciled.kept) {
          nextEntries[id] = reconciled.entry;
        } else {
          nextNotice = reconciled.notice;
        }
      }

      let nextOpenSource = state.openSource;
      for (const [idStr, entry] of Object.entries(nextEntries)) {
        const id = Number(idStr);
        if (nextKnown[id]?.reading_hash !== entry.item.reading_hash) {
          nextOpenSource = omitKey(nextOpenSource, id);
        }
      }

      return {
        ...state,
        known: nextKnown,
        hidden: nextHidden,
        saved: nextSaved,
        entries: nextEntries,
        openSource: nextOpenSource,
        notice: nextNotice,
      };
    }

    case 'edited': {
      if (
        event.ownerKey !== state.ownerKey ||
        event.view !== state.view ||
        event.applied !== state.applied
      ) {
        return state;
      }
      const id = event.item.email.id;
      if (state.hidden[id] !== undefined || state.saving[id] !== undefined) {
        return state;
      }
      const itemVersion = event.item.review?.version ?? 0;
      const existing = state.entries[id];
      if (existing !== undefined) {
        if (
          existing.problem === 'STALE_VERSION' ||
          event.item.reading_hash !== existing.draft.reading_hash ||
          itemVersion !== existing.draft.base_version
        ) {
          return state;
        }
      } else {
        const savedMark = state.saved[id];
        if (savedMark !== undefined && itemVersion < savedMark.version) {
          return state;
        }
        if (state.known !== null) {
          const knownItem = state.known[id];
          if (knownItem === undefined) {
            return state;
          }
          const matchesKnown =
            knownItem.reading_hash === event.item.reading_hash && knownItem.version === itemVersion;
          const matchesSaved =
            savedMark !== undefined &&
            savedMark.item !== null &&
            savedMark.item.reading_hash === event.item.reading_hash &&
            savedMark.version === itemVersion;
          if (!matchesKnown && !matchesSaved) {
            return state;
          }
        }
      }

      const baseItem = existing ? existing.item : event.item;
      const currentDraft = existing ? existing.draft : reviewDraftFrom(event.item);
      const nextDraft = applyReviewEdit(currentDraft, event.edit);
      const baseDraft = reviewDraftFrom(baseItem);
      const nextMissing = omitKey(state.missing, id);

      if (isSameReviewDraft(nextDraft, baseDraft)) {
        return {
          ...state,
          missing: nextMissing,
          entries: omitKey(state.entries, id),
        };
      }

      let nextProblem: ReviewProblem = null;
      if (
        existing !== undefined &&
        existing.problem !== null &&
        existing.problem !== 'STALE_VERSION' &&
        'missing' in existing.problem
      ) {
        const remaining = existing.problem.missing.filter((f) => nextDraft.correct[f] === null);
        nextProblem = remaining.length > 0 ? { missing: remaining } : null;
      }

      const seq = state.nextSeq;
      return {
        ...state,
        nextSeq: seq + 1,
        missing: nextMissing,
        entries: {
          ...state.entries,
          [id]: {
            seq,
            item: baseItem,
            draft: nextDraft,
            problem: nextProblem,
            pending: null,
          },
        },
      };
    }

    case 'saveBlocked': {
      const { id, missing } = event;
      if (state.saving[id] !== undefined) {
        return state;
      }
      const existing = state.entries[id];
      if (existing !== undefined) {
        if (existing.problem === 'STALE_VERSION') {
          return state;
        }
        return {
          ...state,
          entries: {
            ...state.entries,
            [id]: { ...existing, problem: { missing } },
          },
        };
      }
      return {
        ...state,
        missing: { ...state.missing, [id]: missing },
      };
    }

    case 'saveStarted': {
      const { id, seq } = event;
      const existing = state.entries[id];
      const nextEntries =
        existing !== undefined && existing.seq === seq
          ? { ...state.entries, [id]: { ...existing, problem: null } }
          : state.entries;
      return {
        ...state,
        saving: { ...state.saving, [id]: seq },
        entries: nextEntries,
      };
    }

    case 'saveFinished': {
      if (event.ownerKey !== state.ownerKey || event.view !== state.view) {
        return state;
      }
      const { id, seq, markSeq, outcome } = event;
      const nextSaving = state.saving[id] === seq ? omitKey(state.saving, id) : state.saving;

      const cutMark = state.cut[id];
      if (cutMark !== undefined && cutMark.seq === seq) {
        const nextCut = omitKey(state.cut, id);
        let nextHidden = state.hidden;
        let nextOpenSource = state.openSource;
        let nextMissing = state.missing;
        let nextNotice = state.notice;

        if (outcome.kind === 'gone') {
          nextHidden = { ...nextHidden, [id]: state.hidden[id] ?? markSeq };
          nextOpenSource = omitKey(nextOpenSource, id);
          nextMissing = omitKey(nextMissing, id);
          if (cutMark.notify) {
            nextNotice = { kind: 'error', error: outcome.error };
          }
        } else if (outcome.kind === 'readingChanged' || outcome.kind === 'failed') {
          if (cutMark.notify) {
            nextNotice = { kind: 'error', error: outcome.error };
          }
        }

        return {
          ...state,
          saving: nextSaving,
          cut: nextCut,
          hidden: nextHidden,
          openSource: nextOpenSource,
          missing: nextMissing,
          notice: nextNotice,
        };
      }

      const entry = state.entries[id];
      const hasMatchingDraft = entry !== undefined && entry.seq === seq;

      let nextSaved = state.saved;
      let nextHidden = state.hidden;
      let nextOpenSource = state.openSource;
      let nextMissing = state.missing;
      let nextEntries = state.entries;
      let nextNotice = state.notice;
      let nextFocus = state.focus;

      if (outcome.kind === 'succeeded') {
        nextSaved = {
          ...nextSaved,
          [id]: {
            version: outcome.item.review?.version ?? 0,
            item: state.applied.status === 'DONE' ? outcome.item : null,
          },
        };
      } else if (outcome.kind === 'gone') {
        nextHidden = { ...nextHidden, [id]: state.hidden[id] ?? markSeq };
        nextSaved = omitKey(nextSaved, id);
        nextOpenSource = omitKey(nextOpenSource, id);
        nextMissing = omitKey(nextMissing, id);
      }

      if (hasMatchingDraft) {
        switch (outcome.kind) {
          case 'succeeded':
            nextEntries = omitKey(nextEntries, id);
            nextOpenSource = omitKey(nextOpenSource, id);
            nextFocus = outcome.focus;
            break;

          case 'staleVersion':
            nextEntries = {
              ...nextEntries,
              [id]: { ...entry, problem: 'STALE_VERSION', pending: null },
            };
            break;

          case 'readingChanged':
            nextEntries = omitKey(nextEntries, id);
            nextNotice = { kind: 'error', error: outcome.error };
            break;

          case 'gone':
            nextEntries = omitKey(nextEntries, id);
            nextNotice = { kind: 'error', error: outcome.error };
            break;

          case 'failed': {
            const withError: ReviewEntry = { ...entry, problem: { error: outcome.error } };
            if (withError.pending !== null) {
              const reconciled = reconcile(withError, withError.pending.item);
              if (reconciled.kept) {
                nextEntries = { ...nextEntries, [id]: reconciled.entry };
              } else {
                nextEntries = omitKey(nextEntries, id);
                nextNotice = reconciled.notice;
              }
            } else {
              nextEntries = { ...nextEntries, [id]: withError };
            }
            break;
          }

          case 'dropped': {
            if (entry.pending !== null) {
              const reconciled = reconcile(entry, entry.pending.item);
              if (reconciled.kept) {
                nextEntries = { ...nextEntries, [id]: reconciled.entry };
              } else {
                nextEntries = omitKey(nextEntries, id);
                nextNotice = reconciled.notice;
              }
            }
            break;
          }
        }
      }

      return {
        ...state,
        saving: nextSaving,
        saved: nextSaved,
        hidden: nextHidden,
        openSource: nextOpenSource,
        missing: nextMissing,
        entries: nextEntries,
        notice: nextNotice,
        focus: nextFocus,
      };
    }

    case 'loadLatest':
      return {
        ...state,
        entries: omitKey(state.entries, event.id),
        missing: omitKey(state.missing, event.id),
      };

    case 'intentRequested':
      if (Object.keys(state.entries).length > 0) {
        return { ...state, intent: event.intent };
      }
      return applyIntentToState(state, event.intent, false);

    case 'intentCancelled':
      return cancelIntent(state);

    case 'intentConfirmed':
      if (state.intent === null) {
        return state;
      }
      return applyIntentToState(state, state.intent, true);

    case 'draftsDiscarded':
      return {
        ...state,
        entries: {},
        missing: {},
        notice: null,
      };

    case 'dateTyped':
      return {
        ...state,
        dateDraft: { from: event.from, to: event.to },
      };

    case 'pageClamped':
      if (event.page === state.applied.page) {
        return state;
      }
      return {
        ...state,
        applied: { ...state.applied, page: event.page },
        known: null,
        saved: stripSavedItems(state.saved),
        openSource: {},
        missing: {},
      };

    case 'sourceToggled': {
      const id = event.id;
      if (!state.openSource[id] && isReadingWithheld(state, id)) {
        return state;
      }
      return {
        ...state,
        openSource: state.openSource[id]
          ? omitKey(state.openSource, id)
          : { ...state.openSource, [id]: true },
      };
    }

    case 'noticeClosed':
      return state.notice === null ? state : { ...state, notice: null };

    case 'focusDone':
      return state.focus === null ? state : { ...state, focus: null };

    case 'sessionNotReady':
      return cancelIntent(state);
  }
}

export function reviewReducer(state: ReviewState, event: ReviewEvent): ReviewState {
  return finalize(reduceEvent(state, event));
}

export function isReadingWithheld(state: ReviewState, id: number): boolean {
  if (state.known === null) {
    return false;
  }
  const entry = state.entries[id];
  if (entry === undefined) {
    return false;
  }
  return state.known[id]?.reading_hash !== entry.item.reading_hash;
}

export function visibleReviewCards(
  state: ReviewState,
  items: readonly EmailReviewItemDto[],
): EmailReviewItemDto[] {
  const cards: EmailReviewItemDto[] = [];
  const seen = new Set<number>();

  for (const serverItem of items) {
    const id = serverItem.email.id;
    if (state.hidden[id] !== undefined) {
      continue;
    }

    let effective: EmailReviewItemDto | null = serverItem;
    const saved = state.saved[id];
    if (saved !== undefined && (serverItem.review?.version ?? 0) < saved.version) {
      effective = saved.item;
    }
    if (effective === null) {
      continue;
    }

    const entry = state.entries[id];
    cards.push(entry !== undefined ? entry.item : effective);
    seen.add(id);
  }

  for (const entry of Object.values(state.entries)) {
    const id = entry.item.email.id;
    if (seen.has(id) || state.hidden[id] !== undefined) {
      continue;
    }
    if (state.saving[id] !== undefined || entry.problem === 'STALE_VERSION') {
      cards.push(entry.item);
      seen.add(id);
    }
  }

  return cards;
}
