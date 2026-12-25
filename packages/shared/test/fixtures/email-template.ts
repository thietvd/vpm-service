import type { EmailTemplateDefinition } from '../../src/index.js';

/** Sender of the TMS template. Tests take addresses from here: Vitest prints the failing lines. */
export const TMS_SENDER = 'support.vhml@tpb.com.vn';

export function testSender(name: string): string {
  return `${name}@example.com`;
}

/** The configurable part of the TPBank TMS template in `bo-doc-email.md` §6.1. A new copy each call. */
export function tmsTemplateDefinition(sender: string[] = [TMS_SENDER]): EmailTemplateDefinition {
  return {
    condition: { sender, subject_hint_regex: '\\bKPSC\\b' },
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
}
