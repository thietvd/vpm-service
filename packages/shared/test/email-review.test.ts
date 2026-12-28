import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import * as shared from '../src/index.js';
import {
  emailReviewSummaryQuerySchema,
  listEmailReviewsQuerySchema,
  readingHashInput,
  REQUIRED_REVIEW_FIELDS,
  REVIEW_FIELDS,
  REVIEW_LINES,
  REVIEW_TARGET,
  reviewRatePercent,
  saveEmailReviewSchema,
  type EmailReviewItemDto,
} from '../src/index.js';
import {
  CHANGES,
  EMPTY_READING,
  EMPTY_READING_HASH_INPUT,
  inForm,
  OTHER_KEY_ORDER,
  READING,
  READING_HASH_INPUT,
  RENAMED_DEVICE,
  SAME_INSTANT,
} from './fixtures/email-review.js';

/** Issue paths and codes only: the rejected value must not reach the test output. */
function issuesOf(schema: z.ZodType, value: unknown): string[] {
  const result = schema.safeParse(value);
  return result.success
    ? []
    : result.error.issues.map((issue) => `${issue.path.join('.')}:${issue.code}`);
}

const ALL_CORRECT = Object.fromEntries(REVIEW_FIELDS.map((field) => [field, true]));
const BODY = {
  base_version: 0,
  reading_hash: '0123456789abcdef'.repeat(4),
  correct: ALL_CORRECT,
  note: null as string | null,
};

describe('constants of the review', () => {
  it('names the seven fields, the five required ones, the lines and the target', () => {
    expect(REVIEW_FIELDS).toEqual([
      'reference_no',
      'equipment',
      'fault_start_time',
      'fault_description',
      'tower',
      'contact',
      'lifecycle',
    ]);
    expect(REQUIRED_REVIEW_FIELDS).toEqual([
      'reference_no',
      'equipment',
      'fault_start_time',
      'fault_description',
      'tower',
    ]);
    expect(REVIEW_LINES).toEqual(['CRS', 'VTM', 'CDM']);
    expect(REVIEW_TARGET).toBe(0.97);
  });

  it('keeps the helpers of the email schemas inside the package', () => {
    const helpers = ['requiredNormalizedText', 'vnFirstDate', 'vnLastDate', 'optionalQuery'];
    expect(Object.keys(shared).filter((name) => helpers.includes(name))).toEqual([]);
  });
});

describe('T04-10: saveEmailReviewSchema', () => {
  it('accepts a complete body and version 0', () => {
    expect(issuesOf(saveEmailReviewSchema, BODY)).toEqual([]);
    expect(issuesOf(saveEmailReviewSchema, { ...BODY, base_version: 7 })).toEqual([]);
  });

  it.each(REVIEW_FIELDS)('needs an answer for %s', (field) => {
    const correct = Object.fromEntries(
      Object.entries(ALL_CORRECT).filter(([name]) => name !== field),
    );
    expect(issuesOf(saveEmailReviewSchema, { ...BODY, correct })).toEqual([
      `correct.${field}:invalid_type`,
    ]);
  });

  it('refuses an unknown key, in the body and in the answers', () => {
    expect(issuesOf(saveEmailReviewSchema, { ...BODY, version: 1 })).toEqual([
      ':unrecognized_keys',
    ]);
    const correct = { ...ALL_CORRECT, address: true };
    expect(issuesOf(saveEmailReviewSchema, { ...BODY, correct })).toEqual([
      'correct:unrecognized_keys',
    ]);
  });

  it.each([
    ['base_version', -1, 'too_small'],
    ['base_version', 1.5, 'invalid_type'],
    ['base_version', 2_147_483_648, 'too_big'],
    ['base_version', null, 'invalid_type'],
    ['reading_hash', 'a'.repeat(63), 'invalid_format'],
    ['reading_hash', 'a'.repeat(65), 'invalid_format'],
    ['reading_hash', 'A'.repeat(64), 'invalid_format'],
    ['reading_hash', `${'a'.repeat(64)}\n`, 'invalid_format'],
    ['correct', { ...ALL_CORRECT, tower: 'true' }, 'invalid_type'],
    ['note', undefined, 'invalid_type'],
    ['note', ' \n ', 'too_small'],
    ['note', 'x'.repeat(501), 'too_big'],
  ])('refuses a wrong %s (%#)', (key, value, code) => {
    const issues = issuesOf(saveEmailReviewSchema, { ...BODY, [key]: value });
    expect(issues.length).toBe(1);
    expect(issues[0]!.startsWith(key) && issues[0]!.endsWith(`:${code}`)).toBe(true);
  });

  it('accepts a note of 500 characters and stores it without the outer spaces', () => {
    const note = 'x'.repeat(500);
    expectSafe(
      saveEmailReviewSchema.parse({ ...BODY, note: ` ${note}\n` }).note === note,
      'the note must be trimmed',
    );
  });
});

describe('T04-10: the queries', () => {
  it('list: CRS, TODO and the first page when nothing is given', () => {
    expect(listEmailReviewsQuerySchema.parse({})).toEqual({
      page: 1,
      page_size: 50,
      line: 'CRS',
      status: 'TODO',
    });
    expect(emailReviewSummaryQuerySchema.parse({})).toEqual({ line: 'CRS' });
  });

  it('an empty parameter counts as missing', () => {
    const { page, page_size, line, status, from, to } = listEmailReviewsQuerySchema.parse({
      line: '',
      status: '',
      from: '',
      to: '',
    });
    expect([page, page_size, line, status, from, to]).toEqual([
      1,
      50,
      'CRS',
      'TODO',
      undefined,
      undefined,
    ]);
  });

  it('list: reads every filter', () => {
    const query = { line: 'VTM', status: 'STALE', from: '2026-12-01', to: '2026-12-02' };
    expect(listEmailReviewsQuerySchema.parse({ ...query, page: '2', page_size: '10' })).toEqual({
      ...query,
      page: 2,
      page_size: 10,
    });
  });

  it.each([
    ['listEmailReviewsQuerySchema', listEmailReviewsQuerySchema],
    ['emailReviewSummaryQuerySchema', emailReviewSummaryQuerySchema],
  ])('%s: the range', (_name, schema) => {
    const range = (from?: string, to?: string) => issuesOf(schema, { from, to });
    expect(range('2026-12-21', '2026-12-21')).toEqual([]);
    expect(range('2026-01-01', '2027-01-01'), '366 days').toEqual([]);
    expect(range('2026-01-01', '2027-01-02'), '367 days').toEqual(['to:custom']);
    expect(range('2026-12-22', '2026-12-21'), 'from after to').toEqual(['to:custom']);
    expect(range('2026-12-21'), 'only from').toEqual(['to:custom']);
    expect(range(undefined, '2026-12-21'), 'only to').toEqual(['from:custom']);
    expect(range('2027-02-30', '2027-03-01').length, 'no such day').toBeGreaterThan(0);
  });

  it('refuses another line and another status', () => {
    for (const schema of [listEmailReviewsQuerySchema, emailReviewSummaryQuerySchema]) {
      expect(issuesOf(schema, { line: 'EKYC' })).toEqual(['line:invalid_value']);
    }
    expect(issuesOf(listEmailReviewsQuerySchema, { status: 'ALL' })).toEqual([
      'status:invalid_value',
    ]);
  });
});

describe('T04-15: reviewRatePercent', () => {
  it.each([
    [2424, 76, 96.9],
    [97, 3, 97],
    [29, 71, 29],
    [1, 2, 33.3],
    [2, 1, 66.6],
    [0, 5, 0],
    [5, 0, 100],
    [0, 0, null],
  ])('%i right and %i wrong: %s', (correct, wrong, wanted) => {
    expect(reviewRatePercent(correct, wrong)).toBe(wanted);
  });
});

describe('T04-06: readingHashInput', () => {
  const inputOf = (change: Partial<EmailReviewItemDto['reading']>) =>
    readingHashInput({ ...READING, ...change });
  const isSame = (change: Partial<EmailReviewItemDto['reading']>) =>
    inputOf(change) === READING_HASH_INPUT;

  it('is the version of the calculation, then the values in a fixed order', () => {
    expectSafe(isSame({}), 'the input of the hash is different');
    expectSafe(
      readingHashInput(EMPTY_READING) === EMPTY_READING_HASH_INPUT,
      'the input of the hash of an empty reading is different',
    );
  });

  it.each(CHANGES)('changes with %s', (_field, change) => {
    expectSafe(!isSame(change), 'the input of the hash must change');
  });

  it('does not change with the names and the station of the device', () => {
    expectSafe(isSame(RENAMED_DEVICE), 'the input of the hash must not change');
  });

  it('is the same for one instant in two time zones and for both forms of an accent', () => {
    expectSafe(isSame(SAME_INSTANT), 'the time zone must not count');
    expectSafe(inputOf(inForm('NFC')) === inputOf(inForm('NFD')), 'the form must not count');
  });

  it('does not depend on the order of the keys', () => {
    expectSafe(isSame(OTHER_KEY_ORDER), 'the order of the keys must not count');
  });
});
