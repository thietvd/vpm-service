import type {
  EmailDetailDto,
  EmailHealthDto,
  EmailListItemDto,
  EmailSourceDto,
  ListEmailMessagesQuery,
  Page,
} from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';

function emailPath(id: number): string {
  return `/emails/${encodeURIComponent(String(id))}`;
}

export function listEmailMessages(
  http: Http,
  query?: Partial<ListEmailMessagesQuery>,
  signal?: AbortSignal,
): Promise<Page<EmailListItemDto>> {
  const q: Record<string, QueryValue> | undefined = query
    ? {
        state: query.state,
        reason: query.reason,
        lifecycle: query.lifecycle,
        customer_id: query.customer_id,
        q: query.q,
        received_from: query.received_from,
        received_to: query.received_to,
        page: query.page,
        page_size: query.page_size,
      }
    : undefined;
  return http.request<Page<EmailListItemDto>>('GET', '/emails', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function getEmailMessage(
  http: Http,
  id: number,
  signal?: AbortSignal,
): Promise<EmailDetailDto> {
  return http.request<EmailDetailDto>('GET', emailPath(id), signal ? { signal } : undefined);
}

/** The original mail as blocks of plain text, never HTML. */
export function getEmailSource(
  http: Http,
  id: number,
  signal?: AbortSignal,
): Promise<EmailSourceDto> {
  return http.request<EmailSourceDto>(
    'GET',
    `${emailPath(id)}/source`,
    signal ? { signal } : undefined,
  );
}

/** Counts only, for the monitoring screen. Needs `email_template.manage`, not `email.handle`. */
export function getEmailHealth(http: Http, signal?: AbortSignal): Promise<EmailHealthDto> {
  return http.request<EmailHealthDto>('GET', '/emails/health', signal ? { signal } : undefined);
}
