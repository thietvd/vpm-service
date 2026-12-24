import type { TFunction } from 'i18next';
import { formatTeamDateTime } from '../teams/team-helpers';

export { formatTeamDateTime as formatSlaDateTime };

export const SLA_LEVEL_COLUMNS = ['without_part', 'with_part', 'active', 'updated_at'] as const;

export type SlaLevelColumn = (typeof SLA_LEVEL_COLUMNS)[number];

export const SLA_01_ALLOWED_FILTERS: Readonly<Record<string, 'boolean' | readonly string[]>> = {};

export const CALENDAR_COLUMNS = [
  'customer',
  'station',
  'weekday',
  'saturday',
  'sunday',
  'holidays',
  'effective_from',
  'version',
] as const;

export type CalendarColumn = (typeof CALENDAR_COLUMNS)[number];

/** Màn SLA-02 dùng `tableKey: 'calendars'` nên tên cột lưu có tiền tố. */
export const SLA_02_ALLOWED_COLUMNS: readonly string[] = CALENDAR_COLUMNS.map(
  (column) => `calendars.${column}`,
);

export const SLA_02_ALLOWED_FILTERS: Readonly<Record<string, 'boolean' | readonly string[]>> = {};

export function formatMinutesAsHours(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const minutes = Number(trimmed);
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 60_000) {
    return null;
  }
  const hours = minutes / 60;
  return Number.isInteger(hours) ? String(hours) : String(Math.round(hours * 100) / 100);
}

export function missingPermissionText(t: TFunction, permission: string): string {
  return t('common:missingPermission', { permission: t(`sla:permissions.${permission}`) });
}
