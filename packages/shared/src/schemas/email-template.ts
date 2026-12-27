import { z } from 'zod';
import { TMS_STEPS } from '../email-codes.js';
import { columnKey } from '../text.js';

const MAX_REGEX_LENGTH = 200;

const regexSource = z
  .string()
  .min(1)
  .max(MAX_REGEX_LENGTH)
  .refine(
    (src) => {
      try {
        new RegExp(src, 'u');
        return true;
      } catch {
        return false;
      }
    },
    { message: 'INVALID_REGEX' },
  );

const column = z.string().normalize('NFC').trim().min(1).max(60);
const source = z.literal('html_table');

const codeField = z.strictObject({
  source,
  column,
  regex: regexSource,
  group: z.number().int().min(0).max(9),
});

export const emailTemplateFieldsSchema = z
  .strictObject({
    terminal_no: codeField,
    reference_no: codeField,
    atm_name: z.strictObject({ source, column }),
    fault_start_time: z.strictObject({
      source,
      column,
      format: z.literal('dd-MMM-yyyy HH:mm:ss'),
      timezone: z.literal('+07:00'),
    }),
    fault_description: z.strictObject({ source, column, keep_raw: z.literal(true) }),
    tower: z.strictObject({
      source,
      column,
      parse: z.literal('first_word_left_right'),
      rest_to: z.literal('tower_note'),
      fallback: z.strictObject({
        source: z.literal('derived'),
        rule: z.literal('tower_v1'),
        flag: z.literal('tower_inferred'),
      }),
    }),
    contacts: z.strictObject({
      source,
      column,
      split_lines: z.literal(true),
      line_format: z.literal('Tên - SĐT - email'),
    }),
    address: z.strictObject({ source, column }),
    step: z.strictObject({
      source,
      column,
      parse: z.literal('last_nonempty_line'),
      raw_to: z.literal('tms_step_raw'),
      allowed: z.array(z.enum(TMS_STEPS)).min(1),
    }),
  })
  .refine(
    (f) => {
      const names = Object.values(f).map((v) => columnKey(v.column));
      return new Set(names).size === names.length;
    },
    { message: 'DUPLICATE_COLUMN' },
  );

export const emailTemplateConditionSchema = z.strictObject({
  sender: z.array(z.email().toLowerCase()).min(1).max(20),
  subject_hint_regex: regexSource,
});

export const emailTemplateOptionsSchema = z.strictObject({
  require_dmarc_pass: z.boolean(),
  repeat_window_hours: z.number().int().min(1).max(168),
});

export const emailTemplateDefaultsSchema = z.strictObject({
  ticket_type: z.literal('Corrective Maintenance'),
  fault_level: z.literal('Normal'),
  status: z.literal('NEW'),
  source: z.literal('EMAIL'),
});

export const emailTemplateDefinitionSchema = z.strictObject({
  condition: emailTemplateConditionSchema,
  fields: emailTemplateFieldsSchema,
  options: emailTemplateOptionsSchema,
  defaults: emailTemplateDefaultsSchema,
});

export type EmailTemplateFields = z.infer<typeof emailTemplateFieldsSchema>;
export type EmailTemplateCondition = z.infer<typeof emailTemplateConditionSchema>;
export type EmailTemplateOptions = z.infer<typeof emailTemplateOptionsSchema>;
export type EmailTemplateDefaults = z.infer<typeof emailTemplateDefaultsSchema>;
export type EmailTemplateDefinition = z.infer<typeof emailTemplateDefinitionSchema>;
