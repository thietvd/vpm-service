import type {
  EmailReviewItemDto,
  EmailReviewSummaryDto,
  EmailReviewSummaryQuery,
  ListEmailReviewsQuery,
  Page,
  SaveEmailReviewInput,
} from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';

/** Lists emails to review for a line, period and status, newest first. */
export function listEmailReviews(
  http: Http,
  query?: Partial<ListEmailReviewsQuery>,
  signal?: AbortSignal,
): Promise<Page<EmailReviewItemDto>> {
  const q: Record<string, QueryValue> | undefined = query
    ? {
        line: query.line,
        from: query.from,
        to: query.to,
        status: query.status,
        page: query.page,
        page_size: query.page_size,
      }
    : undefined;
  return http.request<Page<EmailReviewItemDto>>('GET', '/emails/reviews', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

/** Field-level accuracy summary for a line and period. */
export function getEmailReviewSummary(
  http: Http,
  query?: Partial<EmailReviewSummaryQuery>,
  signal?: AbortSignal,
): Promise<EmailReviewSummaryDto> {
  const q: Record<string, QueryValue> | undefined = query
    ? {
        line: query.line,
        from: query.from,
        to: query.to,
      }
    : undefined;
  return http.request<EmailReviewSummaryDto>('GET', '/emails/reviews/summary', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

/** Saves the coordinator's manual review of what the machine read for one email. */
export function saveEmailReview(
  http: Http,
  emailId: number,
  input: SaveEmailReviewInput,
): Promise<EmailReviewItemDto> {
  return http.request<EmailReviewItemDto>(
    'PUT',
    `/emails/${encodeURIComponent(String(emailId))}/review`,
    { body: input },
  );
}
