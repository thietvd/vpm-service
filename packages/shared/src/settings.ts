import { z } from 'zod';

export const SYSTEM_SETTINGS = {
  timezone: {
    schema: z.literal('+07:00'),
    default: '+07:00' as const,
  },
  bam_don_threshold_seconds: {
    schema: z.number().int().min(1).max(3600),
    default: 60,
  },
  offline_max_delay_hours: {
    schema: z.number().int().min(1).max(168),
    default: 24,
  },
  eml_retention_months: {
    schema: z.number().int().min(1).max(120),
    default: 24,
  },
  'auth.max_failed_logins': {
    schema: z.number().int().min(3).max(20),
    default: 5,
  },
  'auth.lockout_minutes': {
    schema: z.number().int().min(1).max(1440),
    default: 15,
  },
  'auth.session_idle_minutes': {
    schema: z.number().int().min(5).max(1440),
    default: 30,
  },
  'auth.session_absolute_hours': {
    schema: z.number().int().min(1).max(720),
    default: 12,
  },
  'email.queue_wait_minutes': {
    schema: z.number().int().min(1).max(1440),
    default: 15,
  },
  'email.queue_max_waiting': {
    schema: z.number().int().min(1).max(1000),
    default: 10,
  },
} as const;

export type SettingKey = keyof typeof SYSTEM_SETTINGS;

export type SettingValue<K extends SettingKey> = z.infer<(typeof SYSTEM_SETTINGS)[K]['schema']>;

export type SystemSettingsPatch = {
  [K in SettingKey]?: SettingValue<K>;
};

export interface SystemSettingEntry<K extends SettingKey> {
  value: SettingValue<K>;
  default: SettingValue<K>;
}

export type SystemSettingsResponse = {
  [K in SettingKey]: SystemSettingEntry<K>;
};

export const systemSettingsPatchSchema = z.strictObject({
  timezone: SYSTEM_SETTINGS.timezone.schema.optional(),
  bam_don_threshold_seconds: SYSTEM_SETTINGS.bam_don_threshold_seconds.schema.optional(),
  offline_max_delay_hours: SYSTEM_SETTINGS.offline_max_delay_hours.schema.optional(),
  eml_retention_months: SYSTEM_SETTINGS.eml_retention_months.schema.optional(),
  'auth.max_failed_logins': SYSTEM_SETTINGS['auth.max_failed_logins'].schema.optional(),
  'auth.lockout_minutes': SYSTEM_SETTINGS['auth.lockout_minutes'].schema.optional(),
  'auth.session_idle_minutes': SYSTEM_SETTINGS['auth.session_idle_minutes'].schema.optional(),
  'auth.session_absolute_hours': SYSTEM_SETTINGS['auth.session_absolute_hours'].schema.optional(),
  'email.queue_wait_minutes': SYSTEM_SETTINGS['email.queue_wait_minutes'].schema.optional(),
  'email.queue_max_waiting': SYSTEM_SETTINGS['email.queue_max_waiting'].schema.optional(),
});
