import type { Page } from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';
import type { EmailDetail, EmailItem, ListEmailsQuery } from '../tam/email.js';

export function listEmails(
  http: Http,
  query?: ListEmailsQuery,
  signal?: AbortSignal,
): Promise<Page<EmailItem>> {
  const q: Record<string, QueryValue> | undefined = query
    ? {
        state: query.state,
        page: query.page,
        page_size: query.page_size,
      }
    : undefined;
  return http.request<Page<EmailItem>>('GET', '/emails', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function getEmail(http: Http, id: number, signal?: AbortSignal): Promise<EmailDetail> {
  return http.request<EmailDetail>('GET', `/emails/${id}`, signal ? { signal } : undefined);
}
