// TẠM: chốt lại khi máy chủ có module dashboard M8 (GĐ5). Không dùng ở apps/api.

export const WIDGET_NAMES = [
  'today',
  'todo',
  'by_station_status',
  'email_queue',
  'top_faulty_equipment',
] as const;

export type WidgetName = (typeof WIDGET_NAMES)[number];

export interface WidgetTarget {
  path: '/ticket' | '/hop-thu';
  query: Record<string, string | string[]>;
}

export interface WidgetItem {
  key: string;
  label: string | null;
  count: number;
  target: WidgetTarget;
}

export interface WidgetResult {
  name: WidgetName;
  items: WidgetItem[];
}
