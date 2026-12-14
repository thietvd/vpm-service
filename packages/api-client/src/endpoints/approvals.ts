import type { Page } from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';
import type {
  ApproveTicketInput,
  BankTicketListItem,
  BankTicketView,
  RejectBankTicketInput,
  RejectTicketInput,
  SaveReviewCommentInput,
  SignBankInput,
  TicketDetail,
  TicketListItem,
} from '../tam/ticket.js';

export function listApprovals(
  http: Http,
  query?: { page?: number; page_size?: number },
  signal?: AbortSignal,
): Promise<Page<TicketListItem>> {
  const q: Record<string, QueryValue> | undefined = query
    ? { page: query.page, page_size: query.page_size }
    : undefined;
  return http.request<Page<TicketListItem>>('GET', '/approvals', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function listBankApprovals(
  http: Http,
  query?: { page?: number; page_size?: number },
  signal?: AbortSignal,
): Promise<Page<BankTicketListItem>> {
  const q: Record<string, QueryValue> | undefined = query
    ? { page: query.page, page_size: query.page_size }
    : undefined;
  return http.request<Page<BankTicketListItem>>('GET', '/approvals', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function signBank(
  http: Http,
  id: number,
  input: SignBankInput,
  idempotencyKey: string,
): Promise<BankTicketView> {
  return http.request<BankTicketView>('POST', `/tickets/${id}/signs`, {
    body: input,
    idempotencyKey,
  });
}

export function approveTicket(
  http: Http,
  id: number,
  input: ApproveTicketInput,
): Promise<TicketDetail> {
  return http.request<TicketDetail>('POST', `/tickets/${id}/approve`, {
    body: input,
  });
}

export function saveReviewComment(
  http: Http,
  id: number,
  input: SaveReviewCommentInput,
): Promise<TicketDetail> {
  return http.request<TicketDetail>('PUT', `/tickets/${id}/review-comment`, {
    body: input,
  });
}

export function rejectTicket(
  http: Http,
  id: number,
  input: RejectTicketInput,
): Promise<TicketDetail> {
  return http.request<TicketDetail>('POST', `/tickets/${id}/reject`, {
    body: input,
  });
}

export function rejectBankTicket(
  http: Http,
  id: number,
  input: RejectBankTicketInput,
): Promise<BankTicketView> {
  return http.request<BankTicketView>('POST', `/tickets/${id}/reject`, {
    body: input,
  });
}
