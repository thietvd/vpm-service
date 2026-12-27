import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { emailTemplateDefinitionSchema } from '../src/index.js';
import { testSender, tmsTemplateDefinition } from './fixtures/email-template.js';

type Loose = Record<string, Record<string, unknown>>;

/** Issue path and code only: the rejected value must not reach the test output. */
function issuesOf(change: (def: Loose, fields: Loose) => void): string[] {
  const def = tmsTemplateDefinition() as unknown as Loose;
  change(def, def['fields'] as Loose);
  const result = emailTemplateDefinitionSchema.safeParse(def);
  return result.success
    ? []
    : result.error.issues.map((issue) => `${issue.path.join('.')}:${issue.code}`);
}

describe('emailTemplateDefinitionSchema', () => {
  it('T01-02: accepts the TMS template of the design and returns the same data', () => {
    const parsed = emailTemplateDefinitionSchema.safeParse(tmsTemplateDefinition());
    expectSafe(
      parsed.success && isDeepStrictEqual(parsed.data, tmsTemplateDefinition()),
      'The TMS template must come back unchanged',
    );
  });

  it('T01-02: lowercases senders and normalizes column names', () => {
    const def = tmsTemplateDefinition([testSender('Alerts').toUpperCase()]);
    def.fields.address.column = '  Địa chỉ '.normalize('NFD');
    const { data } = emailTemplateDefinitionSchema.safeParse(def);
    expectSafe(
      isDeepStrictEqual(data?.condition.sender, [testSender('alerts')]),
      'The sender must be lowercase',
    );
    expectSafe(
      data?.fields.address.column === 'Địa chỉ'.normalize('NFC'),
      'The column name must be trimmed and in NFC',
    );
  });

  it.each<[string, string, (def: Loose, fields: Loose) => void]>([
    ['unknown key at the root', ':unrecognized_keys', (def) => (def['extra'] = {})],
    [
      'unknown key in condition',
      'condition:unrecognized_keys',
      (def) => (def['condition']!['extra'] = 1),
    ],
    ['unknown field', 'fields:unrecognized_keys', (_def, fields) => (fields['events'] = {})],
    [
      'unknown key in a field',
      'fields.step:unrecognized_keys',
      (_def, fields) => (fields['step']!['extra'] = 1),
    ],
    [
      'unknown key in the tower fallback',
      'fields.tower.fallback:unrecognized_keys',
      (_def, fields) => ((fields['tower']!['fallback'] as Loose)['extra'] = {}),
    ],
    [
      'unknown key in options',
      'options:unrecognized_keys',
      (def) => (def['options']!['extra'] = 1),
    ],
    [
      'unknown key in defaults',
      'defaults:unrecognized_keys',
      (def) => (def['defaults']!['extra'] = 1),
    ],
    [
      'broken regex',
      'fields.terminal_no.regex:custom',
      (_def, fields) => (fields['terminal_no']!['regex'] = '('),
    ],
    [
      'broken subject regex',
      'condition.subject_hint_regex:custom',
      (def) => (def['condition']!['subject_hint_regex'] = '('),
    ],
    [
      'regex that only the u flag rejects',
      'fields.reference_no.regex:custom',
      (_def, fields) => (fields['reference_no']!['regex'] = '\\a'),
    ],
    [
      'regex of 201 characters',
      'fields.terminal_no.regex:too_big',
      (_def, fields) => (fields['terminal_no']!['regex'] = 'a'.repeat(201)),
    ],
    [
      'two columns that differ only by letter case',
      'fields:custom',
      (_def, fields) => (fields['atm_name']!['column'] = 'atm id'),
    ],
    [
      'two columns that differ only by the spaces in them',
      'fields:custom',
      (_def, fields) => (fields['atm_name']!['column'] = 'ATM \u00a0\t ID'),
    ],
    [
      'column name of 61 characters',
      'fields.address.column:too_big',
      (_def, fields) => (fields['address']!['column'] = 'a'.repeat(61)),
    ],
    [
      'regex group 10',
      'fields.terminal_no.group:too_big',
      (_def, fields) => (fields['terminal_no']!['group'] = 10),
    ],
    [
      'no allowed step',
      'fields.step.allowed:too_small',
      (_def, fields) => (fields['step']!['allowed'] = []),
    ],
    [
      'step outside TMS_STEPS',
      'fields.step.allowed.0:invalid_value',
      (_def, fields) => (fields['step']!['allowed'] = ['Opening']),
    ],
    [
      'repeat window of 0 hours',
      'options.repeat_window_hours:too_small',
      (def) => (def['options']!['repeat_window_hours'] = 0),
    ],
    [
      'repeat window of 169 hours',
      'options.repeat_window_hours:too_big',
      (def) => (def['options']!['repeat_window_hours'] = 169),
    ],
    ['no sender', 'condition.sender:too_small', (def) => (def['condition']!['sender'] = [])],
    [
      '21 senders',
      'condition.sender:too_big',
      (def) =>
        (def['condition']!['sender'] = Array.from({ length: 21 }, (_, i) => testSender(`a${i}`))),
    ],
  ])('T01-03: rejects %s', (_name, issue, change) => {
    expect(issuesOf(change)).toEqual([issue]);
  });

  it.each([
    'terminal_no',
    'reference_no',
    'atm_name',
    'fault_start_time',
    'fault_description',
    'tower',
    'contacts',
    'address',
  ])('T01-03: rejects unknown key in fields.%s', (name) => {
    expect(issuesOf((_def, fields) => (fields[name]!['extra'] = 1))).toEqual([
      `fields.${name}:unrecognized_keys`,
    ]);
  });

  it('T01-03: accepts the boundary values', () => {
    expect(
      issuesOf((def, fields) => {
        fields['terminal_no']!['regex'] = 'a'.repeat(200);
        def['options']!['repeat_window_hours'] = 1;
      }),
    ).toEqual([]);
    expect(issuesOf((def) => (def['options']!['repeat_window_hours'] = 168))).toEqual([]);
  });
});
