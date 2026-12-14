import type { Http } from '../http.js';
import type { WidgetName, WidgetResult } from '../tam/dashboard.js';

export function getWidget(
  http: Http,
  name: WidgetName,
  signal?: AbortSignal,
): Promise<WidgetResult> {
  return http.request<WidgetResult>(
    'GET',
    `/dashboard/widgets/${encodeURIComponent(name)}`,
    signal ? { signal } : undefined,
  );
}
