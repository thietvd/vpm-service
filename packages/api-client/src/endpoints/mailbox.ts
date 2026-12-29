import type {
  EmailActionResultDto,
  EmailDetailDto,
  EmailHealthDto,
  EmailListItemDto,
  EmailQueueAlertDto,
  EmailSourceDto,
  IgnoreEmailInput,
  ListEmailMessagesQuery,
  ListEmailQueueQuery,
  Page,
  UpdateEmailManualInput,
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

/** The mails that wait for a person, oldest first. */
export function listEmailQueue(
  http: Http,
  query?: Partial<ListEmailQueueQuery>,
  signal?: AbortSignal,
): Promise<Page<EmailListItemDto>> {
  const q: Record<string, QueryValue> | undefined = query
    ? {
        handled: query.handled,
        reason: query.reason,
        q: query.q,
        page: query.page,
        page_size: query.page_size,
      }
    : undefined;
  return http.request<Page<EmailListItemDto>>('GET', '/emails/queue', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

/** Replaces every correction of the mail. Null means "use what the machine read". */
export function updateEmailManual(
  http: Http,
  id: number,
  input: UpdateEmailManualInput,
): Promise<EmailActionResultDto> {
  return http.request<EmailActionResultDto>('PUT', `${emailPath(id)}/manual`, { body: input });
}

/** Cannot be undone. */
export function ignoreEmail(
  http: Http,
  id: number,
  input: IgnoreEmailInput,
): Promise<EmailActionResultDto> {
  return http.request<EmailActionResultDto>('POST', `${emailPath(id)}/ignore`, { body: input });
}

/** Processes the mail now and answers with the result. */
export function reprocessEmail(http: Http, id: number): Promise<EmailActionResultDto> {
  return http.request<EmailActionResultDto>('POST', `${emailPath(id)}/reprocess`);
}

/** Counts only, for the monitoring screen. Needs `email_template.manage`, not `email.handle`. */
export function getEmailHealth(http: Http, signal?: AbortSignal): Promise<EmailHealthDto> {
  return http.request<EmailHealthDto>('GET', '/emails/health', signal ? { signal } : undefined);
}

/** Queue backlog count and longest working-time wait in caller scope. Needs `email.handle`. */
export function getEmailQueueAlert(
  http: Http,
  signal?: AbortSignal,
): Promise<EmailQueueAlertDto> {
  return http.request<EmailQueueAlertDto>(
    'GET',
    '/emails/queue/alert',
    signal ? { signal } : undefined,
  );
}
