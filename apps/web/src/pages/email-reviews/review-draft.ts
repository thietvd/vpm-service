import {
  EMAIL_REVIEW_MAX_DAYS,
  listEmailReviewsQuerySchema,
  normalizeText,
  REVIEW_FIELDS,
  reviewRatePercent,
  toVnIso,
  type EmailReviewItemDto,
  type ReviewField,
  type ReviewLine,
  type SaveEmailReviewInput,
} from '@vpm/shared';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PERIOD_DAYS = 7;

export type ReviewDraft = {
  correct: Record<ReviewField, boolean | null>;
  note: string;
  reading_hash: string;
  base_version: number;
};

function emptyCorrect(): Record<ReviewField, boolean | null> {
  return Object.fromEntries(REVIEW_FIELDS.map((field) => [field, null])) as Record<
    ReviewField,
    boolean | null
  >;
}

/**
 * Initial draft for one email card.
 * Unreviewed and STALE cards start with all seven fields unselected and an empty note, while
 * `base_version` always carries `review?.version ?? 0` (including STALE).
 */
export function reviewDraftFrom(item: EmailReviewItemDto): ReviewDraft {
  const { review, reading_hash } = item;
  if (review === null || review.stale) {
    return {
      correct: emptyCorrect(),
      note: '',
      reading_hash,
      base_version: review?.version ?? 0,
    };
  }
  const correct = Object.fromEntries(
    REVIEW_FIELDS.map((field) => [field, review.correct[field]]),
  ) as Record<ReviewField, boolean | null>;
  return {
    correct,
    note: review.note ?? '',
    reading_hash,
    base_version: review.version,
  };
}

/** True when two drafts have identical answers, note, hash, and base version. */
export function isSameReviewDraft(a: ReviewDraft, b: ReviewDraft): boolean {
  return (
    a.reading_hash === b.reading_hash &&
    a.base_version === b.base_version &&
    a.note === b.note &&
    REVIEW_FIELDS.every((field) => a.correct[field] === b.correct[field])
  );
}

/** Validates that every field has a boolean answer and builds the PUT body. */
export function toReviewInput(
  d: ReviewDraft,
): { ok: true; input: SaveEmailReviewInput } | { ok: false; missing: ReviewField[] } {
  const missing = REVIEW_FIELDS.filter((field) => d.correct[field] === null);
  if (missing.length > 0) {
    return { ok: false, missing };
  }
  const correct = Object.fromEntries(
    REVIEW_FIELDS.map((field) => [field, field === 'tower' || d.correct[field] === true]),
  ) as Record<ReviewField, boolean>;
  return {
    ok: true,
    input: {
      base_version: d.base_version,
      reading_hash: d.reading_hash,
      correct,
      note: normalizeText(d.note),
    },
  };
}

/**
 * Formats a field's accuracy rounded down to one decimal digit using exact counts.
 * Returns "–" when nothing has been reviewed.
 */
export function formatReviewRate(lng: string, field: { correct: number; wrong: number }): string {
  const pct = reviewRatePercent(field.correct, field.wrong);
  if (pct === null) {
    return '–';
  }
  const formatted = pct.toFixed(1);
  return lng.toLowerCase().startsWith('en') ? `${formatted}%` : `${formatted.replace('.', ',')}%`;
}

/** Last 7 days in Vietnam time (+07:00), today included. */
export function defaultReviewPeriod(now = new Date()): { from: string; to: string } {
  return {
    from: toVnIso(new Date(now.getTime() - (DEFAULT_PERIOD_DAYS - 1) * DAY_MS)).slice(0, 10),
    to: toVnIso(now).slice(0, 10),
  };
}

export type ReviewDateError = 'dateRequired' | 'invalidDate' | 'invalidRange' | 'rangeTooLarge';

export type ValidatedReviewPeriod =
  | { ok: true; from: string; to: string }
  | { ok: false; fromError: ReviewDateError | null; toError: ReviewDateError | null };

/** Validates `from` and `to` with `listEmailReviewsQuerySchema`, always requiring both dates. */
export function validateReviewPeriod(
  line: ReviewLine,
  from: string,
  to: string,
): ValidatedReviewPeriod {
  if (from === '' || to === '') {
    const partial = listEmailReviewsQuerySchema.safeParse({
      line,
      from,
      to,
      status: 'TODO',
      page: 1,
      page_size: 10,
    });
    const hasInvalid = (field: 'from' | 'to') =>
      !partial.success &&
      partial.error.issues.some(
        (issue) =>
          issue.path[0] === field && issue.message !== 'from and to must be given together',
      );
    return {
      ok: false,
      fromError: from === '' ? 'dateRequired' : hasInvalid('from') ? 'invalidDate' : null,
      toError: to === '' ? 'dateRequired' : hasInvalid('to') ? 'invalidDate' : null,
    };
  }
  const parsed = listEmailReviewsQuerySchema.safeParse({
    line,
    from,
    to,
    status: 'TODO',
    page: 1,
    page_size: 10,
  });
  if (parsed.success) {
    return { ok: true, from: parsed.data.from!, to: parsed.data.to! };
  }
  const issueOf = (field: 'from' | 'to') =>
    parsed.error.issues.find((issue) => issue.path[0] === field);
  const fromIssue = issueOf('from');
  const toIssue = issueOf('to');
  let toError: ReviewDateError | null = null;
  if (toIssue) {
    if (toIssue.message === 'to must not be before from') {
      toError = 'invalidRange';
    } else if (toIssue.message.includes(String(EMAIL_REVIEW_MAX_DAYS))) {
      toError = 'rangeTooLarge';
    } else {
      toError = 'invalidDate';
    }
  }
  return {
    ok: false,
    fromError: fromIssue ? 'invalidDate' : null,
    toError,
  };
}
