import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { TPBANK_TMS_CONFIG } from '../src/config.js';
import { processBatch } from '../src/process-batch.js';
import { toExpected } from './expected-adapter.js';
import { loadExpected, loadSamples } from './load-samples.js';

export const CHECKED_FIELDS: string[] = [
  'filter_action',
  'reject_reason',
  'sender',
  'sender_ok',
  'subject_ok',
  'is_re_fw',
  'auth',
  'has_field_table',
  'terminal_no',
  'reference_no',
  'machine_type',
  'location_tag',
  'step',
  'step_raw',
  'step_multi_line',
  'step_valid',
  'problem_first_line',
  'contacts_count',
  'has_primary_contact',
  'events_count',
  'email_type',
  'fault_start_time',
  'tower',
  'tower_note',
  'tower_inferred',
  'tower_raw_kind',
  'intro_form',
  'fault_name',
  'fault_category',
  'is_d10_review_fault',
  'lifecycle',
  'queue_reason',
  'repeat_24h',
  'repeat_24h_same_problem',
];

const METADATA_FIELDS = new Set(['file', 'synthetic', 'coverage', 'note']);

interface Mismatch {
  file: string;
  field: string;
  got: unknown;
  want: unknown;
}

describe('golden 70-email suite', () => {
  it('checks all 34 non-metadata fields of every entry in expected.json', () => {
    const expectedList = loadExpected();
    expect(CHECKED_FIELDS).toHaveLength(34);
    expect(new Set(CHECKED_FIELDS).size).toBe(34);

    const sortedChecked = [...CHECKED_FIELDS].sort();
    for (const entry of expectedList) {
      const entryFields = Object.keys(entry)
        .filter((key) => !METADATA_FIELDS.has(key))
        .sort();
      expect(entryFields, `field set mismatch in ${String(entry['file'])}`).toEqual(sortedChecked);
    }
  });

  it('matches expected.json on all checked fields for 70/70 emails', async () => {
    const samples = loadSamples();
    const expectedList = loadExpected();
    const expectedByFile = new Map<string, Record<string, unknown>>(
      expectedList.map((entry) => [String(entry['file']), entry]),
    );

    const outcomes = await processBatch(samples, TPBANK_TMS_CONFIG);
    expect(outcomes.length).toBe(70);

    const mismatches: Mismatch[] = [];
    for (const outcome of outcomes) {
      const wantRecord = expectedByFile.get(outcome.file);
      if (!wantRecord) {
        mismatches.push({
          file: outcome.file,
          field: '<missing-expected-entry>',
          got: outcome.file,
          want: 'entry in expected.json',
        });
        continue;
      }

      const gotRecord = toExpected(outcome);
      for (const field of CHECKED_FIELDS) {
        const got = gotRecord[field];
        const want = wantRecord[field];
        if (!isDeepStrictEqual(got, want)) {
          mismatches.push({ file: outcome.file, field, got, want });
        }
      }
    }

    expect(mismatches).toEqual([]);
  });
});
