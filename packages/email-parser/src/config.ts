import type { EmailTemplateDefinition } from '@vpm/shared';
import { DEFAULT_REVIEW_RULES } from './review-rules.js';
import type { ParserConfig, ReviewRule } from './types.js';

export const TPBANK_TMS_TEMPLATE: EmailTemplateDefinition = {
  condition: { sender: ['support.vhml@tpb.com.vn'], subject_hint_regex: '\\bKPSC\\b' },
  fields: {
    terminal_no: { source: 'html_table', column: 'ATM ID', regex: '^(\\d{8})$', group: 1 },
    reference_no: {
      source: 'html_table',
      column: 'Reference number',
      regex: '\\b([A-Z]{1,4}\\d{10,16})\\b',
      group: 1,
    },
    atm_name: { source: 'html_table', column: 'ATM NAME' },
    fault_start_time: {
      source: 'html_table',
      column: 'Start Date',
      format: 'dd-MMM-yyyy HH:mm:ss',
      timezone: '+07:00',
    },
    fault_description: { source: 'html_table', column: 'Problem', keep_raw: true },
    tower: {
      source: 'html_table',
      column: 'Tower',
      parse: 'first_word_left_right',
      rest_to: 'tower_note',
      fallback: { source: 'derived', rule: 'tower_v1', flag: 'tower_inferred' },
    },
    contacts: {
      source: 'html_table',
      column: 'Contact',
      split_lines: true,
      line_format: 'Tên - SĐT - email',
    },
    address: { source: 'html_table', column: 'Address' },
    step: {
      source: 'html_table',
      column: 'Step',
      parse: 'last_nonempty_line',
      raw_to: 'tms_step_raw',
      allowed: ['Assigned', 'In Progress', 'Arrived', 'Pending Arrival', 'Close'],
    },
  },
  options: { require_dmarc_pass: true, repeat_window_hours: 24 },
  defaults: {
    ticket_type: 'Corrective Maintenance',
    fault_level: 'Normal',
    status: 'NEW',
    source: 'EMAIL',
  },
};

export function parserConfigFrom(
  template: EmailTemplateDefinition,
  opts: { systemSenders: readonly string[]; reviewRules: readonly ReviewRule[] },
): ParserConfig {
  return {
    allowedSenders: [...template.condition.sender],
    systemSenders: [...opts.systemSenders],
    subjectRegex: new RegExp(template.condition.subject_hint_regex, 'u'),
    requireDmarcPass: template.options.require_dmarc_pass,
    reviewRules: opts.reviewRules.map((rule) => ({ ...rule })),
    repeatWindowHours: template.options.repeat_window_hours,
    fields: structuredClone(template.fields),
  };
}

export const TPBANK_TMS_CONFIG: ParserConfig = parserConfigFrom(TPBANK_TMS_TEMPLATE, {
  systemSenders: [],
  reviewRules: DEFAULT_REVIEW_RULES,
});
