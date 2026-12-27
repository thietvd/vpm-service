import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import {
  EMAIL_TEMPLATE_COLUMN_KEYS,
  ignoreEmailSchema,
  listEmailMessagesQuerySchema,
  listEmailQueueQuerySchema,
  reprocessEmailsSchema,
  setEmailTemplateModeSchema,
  updateEmailManualSchema,
  updateEmailTemplateSchema,
  vnDayRange,
} from '../src/index.js';
import { testSender, tmsTemplateDefinition } from './fixtures/email-template.js';

/** Issue paths and codes only: the rejected value must not reach the test output. */
function issuesOf(schema: z.ZodType, value: unknown): string[] {
  const result = schema.safeParse(value);
  return result.success
    ? []
    : result.error.issues.map((issue) => `${issue.path.join('.')}:${issue.code}`);
}

const NO_EDIT = {
  base_version: 1,
  equipment_id: null,
  reference_no: null,
  fault_start_time: null,
  fault_description: null,
  tower: null,
  contact_name: null,
  contact_phone: null,
};

const templateBody = () => ({
  base_version: 1,
  name: 'TMS',
  senders: [testSender('one'), testSender('two')],
  columns: Object.fromEntries(
    EMAIL_TEMPLATE_COLUMN_KEYS.map((key) => [key, tmsTemplateDefinition().fields[key].column]),
  ),
  require_dmarc_pass: true,
  repeat_window_hours: 24,
});

describe('email list queries', () => {
  it('T01-05: rejects received_from after received_to', () => {
    expect(
      issuesOf(listEmailMessagesQuerySchema, {
        received_from: '2026-12-22',
        received_to: '2026-12-21',
      }),
    ).toEqual(['received_to:custom']);
  });

  it.each(['2027-02-30', '2026-13-01', '21/12/2026', '2026-12-21T00:00:00Z', '0000-01-01'])(
    'T01-05: rejects the date %s',
    (date) => {
      expect(issuesOf(listEmailMessagesQuerySchema, { received_from: date }).length).toBe(1);
      expect(issuesOf(listEmailMessagesQuerySchema, { received_to: date }).length).toBe(1);
    },
  );

  it.each(['0001-01-02', '0099-12-21'])('T01-05: accepts the early date %s', (date) => {
    expect(issuesOf(listEmailMessagesQuerySchema, { received_from: date })).toEqual([]);
    expect(issuesOf(listEmailMessagesQuerySchema, { received_to: date })).toEqual([]);
  });

  it('T01-05: 0001-01-01 is accepted as the last day only', () => {
    expect(issuesOf(listEmailMessagesQuerySchema, { received_to: '0001-01-01' })).toEqual([]);
    expect(vnDayRange({ to: '0001-01-01' }).to?.toISOString()).toBe('0001-01-01T17:00:00.000Z');
    expect(issuesOf(listEmailMessagesQuerySchema, { received_from: '0001-01-01' })).toEqual([
      'received_from:custom',
    ]);
  });

  it('T01-06: the first accepted day starts in the year 1 of UTC', () => {
    const range = vnDayRange({ from: '0001-01-02', to: '0001-01-02' });
    expect([range.from.toISOString(), range.to.toISOString()]).toEqual([
      '0001-01-01T17:00:00.000Z',
      '0001-01-02T17:00:00.000Z',
    ]);
  });

  it('T01-06: one day from 00:00 to 24:00 at +07:00', () => {
    const query = listEmailMessagesQuerySchema.parse({
      received_from: '2026-12-21',
      received_to: '2026-12-21',
    });
    const range = vnDayRange({ from: query.received_from, to: query.received_to });
    expect([range.from?.toISOString(), range.to?.toISOString()]).toEqual([
      '2026-12-20T17:00:00.000Z',
      '2026-12-21T17:00:00.000Z',
    ]);
  });

  it('keeps a missing bound open', () => {
    expect(vnDayRange({})).toEqual({ from: undefined, to: undefined });
    expect(vnDayRange({ from: '2026-12-21' }).to).toBe(undefined);
    expect(vnDayRange({ to: '2026-12-21' }).from).toBe(undefined);
  });

  it('reads the filters, and an empty filter other than q counts as missing', () => {
    expect(
      listEmailMessagesQuerySchema.parse({
        state: 'HANG_DOI_TAY',
        reason: 'RE_FW',
        lifecycle: 'TAO_MOI',
        customer_id: '7',
        q: ' INC1 ',
      }),
    ).toEqual({
      page: 1,
      page_size: 50,
      state: 'HANG_DOI_TAY',
      reason: 'RE_FW',
      lifecycle: 'TAO_MOI',
      customer_id: 7,
      q: 'INC1',
    });
    const blank = listEmailMessagesQuerySchema.parse({
      state: '',
      reason: '',
      customer_id: '',
      received_from: '',
    });
    expect(Object.entries(blank).filter(([, value]) => value !== undefined)).toEqual([
      ['page', 1],
      ['page_size', 50],
    ]);
  });

  it.each([
    ['state', 'XONG'],
    ['reason', 'XONG'],
    ['customer_id', '0'],
    ['customer_id', '2147483648'],
  ])('rejects a wrong %s', (key, value) => {
    expect(issuesOf(listEmailMessagesQuerySchema, { [key]: value }).length).toBe(1);
  });

  describe.each([
    ['listEmailMessagesQuerySchema', listEmailMessagesQuerySchema],
    ['listEmailQueueQuerySchema', listEmailQueueQuerySchema],
  ])('T01-05: q of %s', (_name, schema) => {
    it('takes 1 to 200 characters after trimming, and no q means no filter', () => {
      expect(schema.parse({}).q).toBe(undefined);
      expect(schema.parse({ q: ' x ' }).q).toBe('x');
      expect(schema.parse({ q: ` ${'x'.repeat(200)} ` }).q).toBe('x'.repeat(200));
    });

    it.each([
      ['an empty q', '', 'q:too_small'],
      ['spaces only', '   ', 'q:too_small'],
      ['201 characters', 'x'.repeat(201), 'q:too_big'],
    ])('rejects %s', (_case, q, issue) => {
      expect(issuesOf(schema, { q })).toEqual([issue]);
    });
  });

  it('T01-05: turns handled into a boolean, false when missing', () => {
    const handledOf = (query: object) => listEmailQueueQuerySchema.parse(query).handled;
    expect(handledOf({ handled: 'true' })).toBe(true);
    expect(handledOf({ handled: 'false' })).toBe(false);
    expect(handledOf({})).toBe(false);
  });

  it.each(['', 'x', '1'])('T01-05: rejects handled=%s', (handled) => {
    expect(issuesOf(listEmailQueueQuerySchema, { handled })).toEqual(['handled:invalid_value']);
  });

  it('rejects a reason that is not of the manual queue', () => {
    expect(issuesOf(listEmailQueueQuerySchema, { reason: 'RE_FW' }).length).toBe(1);
  });
});

describe('T01-05: bodies reject an unknown key', () => {
  it.each([
    ['updateEmailManualSchema', updateEmailManualSchema, () => NO_EDIT],
    ['ignoreEmailSchema', ignoreEmailSchema, () => ({ base_version: 1, note: 'Trùng' })],
    ['updateEmailTemplateSchema', updateEmailTemplateSchema, templateBody],
    [
      'setEmailTemplateModeSchema',
      setEmailTemplateModeSchema,
      () => ({ base_version: 1, mode: 'OFF' }),
    ],
    [
      'reprocessEmailsSchema',
      reprocessEmailsSchema,
      () => ({ from: '2026-12-21', to: '2026-12-21' }),
    ],
  ] as [string, z.ZodType, () => object][])('%s', (_name, schema, body) => {
    expect(issuesOf(schema, body())).toEqual([]);
    expect(issuesOf(schema, { ...body(), regex: 'x' })).toEqual([':unrecognized_keys']);
  });
});

describe('ignoreEmailSchema', () => {
  const issuesOfNote = (note: string) => issuesOf(ignoreEmailSchema, { base_version: 1, note });

  it('T01-05: rejects a note of spaces only', () => {
    expect(issuesOfNote('  \n ')).toEqual(['note:too_small']);
  });

  it('T01-05: accepts 500 characters and rejects 501', () => {
    expect(issuesOfNote(`  ${'x'.repeat(500)}  `)).toEqual([]);
    expect(issuesOfNote('x'.repeat(501))).toEqual(['note:too_big']);
  });
});

describe('reprocessEmailsSchema', () => {
  it('T01-05: accepts 366 days and rejects 367', () => {
    expect(issuesOf(reprocessEmailsSchema, { from: '2026-01-01', to: '2027-01-01' })).toEqual([]);
    expect(issuesOf(reprocessEmailsSchema, { from: '2026-01-01', to: '2027-01-02' })).toEqual([
      'to:custom',
    ]);
  });

  it('T01-05: rejects from after to, a date that does not exist and a missing bound', () => {
    expect(issuesOf(reprocessEmailsSchema, { from: '2026-12-22', to: '2026-12-21' })).toEqual([
      'to:custom',
    ]);
    for (const body of [{ from: '2026-12-21', to: '2027-02-30' }, { from: '2026-12-21' }]) {
      expect(issuesOf(reprocessEmailsSchema, body).length).toBeGreaterThan(0);
    }
  });
});

describe('updateEmailManualSchema', () => {
  it('needs every key, null included', () => {
    expect(issuesOf(updateEmailManualSchema, NO_EDIT)).toEqual([]);
    for (const key of Object.keys(NO_EDIT)) {
      const rest = Object.fromEntries(Object.entries(NO_EDIT).filter(([name]) => name !== key));
      expect(issuesOf(updateEmailManualSchema, rest).length, key).toBe(1);
    }
  });

  it.each([
    ['equipment_id', 0],
    ['reference_no', '  '],
    ['reference_no', 'x'.repeat(61)],
    ['fault_start_time', '2026-12-21T10:00:00'],
    ['fault_start_time', '2027-02-30T10:00:00+07:00'],
    ['fault_description', ' \n '],
    ['fault_description', 'x'.repeat(4001)],
    ['tower', 'MIDDLE'],
    ['contact_name', 'x'.repeat(201)],
    ['contact_phone', 'N/A'],
  ])('rejects a wrong %s', (key, value) => {
    expect(issuesOf(updateEmailManualSchema, { ...NO_EDIT, [key]: value }).length).toBe(1);
  });

  it('keeps the line breaks of fault_description and cleans the phone number', () => {
    const { data } = updateEmailManualSchema.safeParse({
      ...NO_EDIT,
      fault_start_time: '2026-12-21T10:00:00+07:00',
      fault_description: ' line 1\nline 2 ',
      contact_phone: '+84 900.000.001',
    });
    expectSafe(data?.fault_description === 'line 1\nline 2', 'The line break must stay');
    expectSafe(data?.contact_phone === '0900000001', 'The phone number must be normalized');
  });
});

describe('updateEmailTemplateSchema', () => {
  it('rejects a missing column, a repeated column and a repeated sender', () => {
    const missing = templateBody();
    delete missing.columns['step'];
    expect(issuesOf(updateEmailTemplateSchema, missing).length).toBe(1);

    const repeated = templateBody();
    repeated.columns['step'] = repeated.columns['tower']!.toUpperCase();
    expect(issuesOf(updateEmailTemplateSchema, repeated)).toEqual(['columns:custom']);

    const spaced = templateBody();
    spaced.columns['step'] = spaced.columns['terminal_no']!.replace(' ', ' \u00a0\t ');
    expect(issuesOf(updateEmailTemplateSchema, spaced)).toEqual(['columns:custom']);

    const senders = [testSender('one'), testSender('One')];
    expect(issuesOf(updateEmailTemplateSchema, { ...templateBody(), senders })).toEqual([
      'senders:custom',
    ]);
  });

  it('rejects an unknown column key', () => {
    const body = templateBody();
    body.columns['regex'] = 'x';
    expect(issuesOf(updateEmailTemplateSchema, body)).toEqual(['columns:unrecognized_keys']);
  });
});
