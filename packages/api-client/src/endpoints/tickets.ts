import type { Page } from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';
import type {
  AddPartInput,
  AddPhotoInput,
  AssignTicketInput,
  BankTicketListItem,
  BankTicketView,
  CreateTicketInput,
  SignFieldInput,
  TicketDetail,
  TicketListItem,
  TicketQuery,
  TransitionTicketInput,
  UpdateTicketInput,
} from '../tam/ticket.js';

function toTicketQueryParams(query?: TicketQuery): Record<string, QueryValue> | undefined {
  if (!query) {
    return undefined;
  }
  return {
    status: query.status,
    station_id: query.station_id,
    customer_id: query.customer_id,
    equipment_id: query.equipment_id,
    engineer_id: query.engineer_id,
    ticket_type: query.ticket_type,
    q: query.q,
    overtime: query.overtime,
    call_in_from: query.call_in_from,
    call_in_to: query.call_in_to,
    page: query.page,
    page_size: query.page_size,
  };
}

export function listTickets(
  http: Http,
  query?: TicketQuery,
  signal?: AbortSignal,
): Promise<Page<TicketListItem>> {
  const q = toTicketQueryParams(query);
  return http.request<Page<TicketListItem>>('GET', '/tickets', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function listBankTickets(
  http: Http,
  query?: TicketQuery,
  signal?: AbortSignal,
): Promise<Page<BankTicketListItem>> {
  const q = toTicketQueryParams(query);
  return http.request<Page<BankTicketListItem>>('GET', '/tickets', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function listMyTickets(
  http: Http,
  query?: { page?: number; page_size?: number },
  signal?: AbortSignal,
): Promise<Page<TicketListItem>> {
  const q: Record<string, QueryValue> | undefined = query
    ? { page: query.page, page_size: query.page_size }
    : undefined;
  return http.request<Page<TicketListItem>>('GET', '/me/tickets', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function getTicket(http: Http, id: number, signal?: AbortSignal): Promise<TicketDetail> {
  return http.request<TicketDetail>('GET', `/tickets/${id}`, signal ? { signal } : undefined);
}

export function getBankTicket(
  http: Http,
  id: number,
  signal?: AbortSignal,
): Promise<BankTicketView> {
  return http.request<BankTicketView>('GET', `/tickets/${id}`, signal ? { signal } : undefined);
}

export function createTicket(
  http: Http,
  input: CreateTicketInput,
  idempotencyKey: string,
): Promise<TicketDetail> {
  return http.request<TicketDetail>('POST', '/tickets', {
    body: input,
    idempotencyKey,
  });
}

export function assignTicket(
  http: Http,
  id: number,
  input: AssignTicketInput,
): Promise<TicketDetail> {
  return http.request<TicketDetail>('POST', `/tickets/${id}/assign`, {
    body: input,
  });
}

export function transitionTicket(
  http: Http,
  id: number,
  input: TransitionTicketInput,
): Promise<TicketDetail> {
  return http.request<TicketDetail>('POST', `/tickets/${id}/transition`, {
    body: input,
  });
}

export function updateTicket(
  http: Http,
  id: number,
  input: UpdateTicketInput,
): Promise<TicketDetail> {
  return http.request<TicketDetail>('PUT', `/tickets/${id}`, {
    body: input,
  });
}

export function addPart(
  http: Http,
  id: number,
  input: AddPartInput,
  idempotencyKey: string,
): Promise<TicketDetail> {
  return http.request<TicketDetail>('POST', `/tickets/${id}/parts`, {
    body: input,
    idempotencyKey,
  });
}

export function deletePart(http: Http, id: number, partId: number): Promise<TicketDetail> {
  return http.request<TicketDetail>('DELETE', `/tickets/${id}/parts/${partId}`);
}

export function addPhoto(
  http: Http,
  id: number,
  input: AddPhotoInput,
  idempotencyKey: string,
): Promise<TicketDetail> {
  return http.request<TicketDetail>('POST', `/tickets/${id}/files`, {
    body: input,
    idempotencyKey,
  });
}

export function deletePhoto(http: Http, id: number, fileId: number): Promise<TicketDetail> {
  return http.request<TicketDetail>('DELETE', `/tickets/${id}/files/${fileId}`);
}

export function signField(
  http: Http,
  id: number,
  input: SignFieldInput,
  idempotencyKey: string,
): Promise<TicketDetail> {
  return http.request<TicketDetail>('POST', `/tickets/${id}/signs`, {
    body: input,
    idempotencyKey,
  });
}
