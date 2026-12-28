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
  type Reading = EmailReviewItemDto['reading'];
  const READING: Reading = {
    reference_no: 'INC000000000001',
    equipment: {
      id: 7,
      serial_no: 'SN-7',
      terminal_no: '00900001',
      equipment_type: 'I60XL',
      station: { id: 1, name: 'Station A' },
    },
    fault_start_time: '2026-12-09T09:00:00+07:00',
    fault_description: 'Lỗi đầu đọc thẻ\nline 2',
    tower: 'LEFT',
    tower_inferred: false,
    contact: { name: 'Test Person', phone: '0900000001', source: 'EMAIL' },
    lifecycle: 'TAO_MOI',
  };
  const base = readingHashInput(READING);
  const isSame = (change: Partial<Reading>) => readingHashInput({ ...READING, ...change }) === base;

  it('is the version of the calculation, then the values in a fixed order', () => {
    expectSafe(
      base ===
        '[1,"INC000000000001",7,"2026-12-09T02:00:00.000Z","Lỗi đầu đọc thẻ\\nline 2","LEFT",false,["Test Person","0900000001","EMAIL"],"TAO_MOI"]'.normalize(
          'NFC',
        ),
      'the input of the hash is different',
    );
    expectSafe(
      readingHashInput({
        reference_no: null,
        equipment: null,
        fault_start_time: null,
        fault_description: '',
        tower: 'RIGHT',
        tower_inferred: true,
        contact: null,
        lifecycle: null,
      }) === '[1,null,null,null,"","RIGHT",true,null,null]',
      'the input of the hash of an empty reading is different',
    );
  });

  it.each<[string, Partial<Reading>]>([
    ['reference_no', { reference_no: 'INC000000000002' }],
    ['equipment', { equipment: { ...READING.equipment!, id: 8 } }],
    ['fault_start_time', { fault_start_time: '2026-12-09T09:00:01+07:00' }],
    ['fault_description', { fault_description: 'Other' }],
    ['tower', { tower: 'RIGHT' }],
    ['tower_inferred', { tower_inferred: true }],
    ['contact.name', { contact: { ...READING.contact!, name: 'Other' } }],
    ['contact.phone', { contact: { ...READING.contact!, phone: '0900000002' } }],
    ['contact.source', { contact: { ...READING.contact!, source: 'DANH_BA' } }],
    ['lifecycle', { lifecycle: 'BO_SUNG' }],
  ])('changes with %s', (_name, change) => {
    expect(isSame(change)).toBe(false);
  });

  it('does not change with the names and the station of the device', () => {
    const equipment = {
      id: 7,
      serial_no: 'SN-8',
      terminal_no: null,
      equipment_type: null,
      station: { id: 2, name: 'Station B' },
    };
    expect(isSame({ equipment })).toBe(true);
  });

  it('is the same for one instant in two time zones and for both forms of an accent', () => {
    expect(isSame({ fault_start_time: '2026-12-09T02:00:00Z' })).toBe(true);
    const { fault_description, contact } = READING;
    for (const form of ['NFC', 'NFD'] as const) {
      expect(isSame({ fault_description: fault_description.normalize(form) }), form).toBe(true);
    }
    const nameOf = (form: 'NFC' | 'NFD') =>
      readingHashInput({ ...READING, contact: { ...contact!, name: 'Người'.normalize(form) } });
    expect(nameOf('NFC') === nameOf('NFD')).toBe(true);
  });

  it('does not depend on the order of the keys', () => {
    const contact = { source: 'EMAIL', phone: '0900000001', name: 'Test Person' } as const;
    expect(isSame({ contact })).toBe(true);
  });
});
