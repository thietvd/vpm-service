import type { AuditLogDto, ListAuditQuery, Page } from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';

export function listAudit(
  http: Http,
  query?: Partial<ListAuditQuery>,
  signal?: AbortSignal,
): Promise<Page<AuditLogDto>> {
  const q: Record<string, QueryValue> | undefined = query
    ? {
        entity: query.entity,
        entity_id: query.entity_id,
        user_id: query.user_id,
        from: query.from,
        to: query.to,
        page: query.page,
        page_size: query.page_size,
      }
    : undefined;
  return http.request<Page<AuditLogDto>>('GET', '/audit', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}
