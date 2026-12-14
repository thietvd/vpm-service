import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  addPart,
  addPhoto,
  assignTicket,
  createTicket,
  deletePart,
  deletePhoto,
  getBankTicket,
  getTicket,
  listBankTickets,
  listMyTickets,
  listTickets,
  signField,
  transitionTicket,
  updateTicket,
  type AddPartInput,
  type AddPhotoInput,
  type AssignTicketInput,
  type BankTicketListItem,
  type BankTicketView,
  type CreateTicketInput,
  type SignFieldInput,
  type TicketDetail,
  type TicketListItem,
  type TicketQuery,
  type TransitionTicketInput,
  type UpdateTicketInput,
} from '@vpm/api-client';
import type { Page } from '@vpm/shared';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

async function invalidateAfterTicketWrite(
  qc: ReturnType<typeof useQueryClient>,
  userId: number | null,
  detail: TicketDetail,
): Promise<void> {
  qc.setQueryData(['tickets', 'getTicket', userId, detail.id], detail);
  await Promise.all([
    qc.invalidateQueries({ queryKey: ['tickets', 'listTickets'] }),
    qc.invalidateQueries({ queryKey: ['tickets', 'listMyTickets'] }),
    qc.invalidateQueries({ queryKey: ['approvals', 'listApprovals'] }),
    qc.invalidateQueries({ queryKey: ['dashboard'] }),
    qc.invalidateQueries({ queryKey: ['reports'] }),
  ]);
}

export function useListTickets(query?: TicketQuery, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<Page<TicketListItem>>({
    queryKey: ['tickets', 'listTickets', userId, query ?? null],
    queryFn: ({ signal }) => listTickets(http, query, signal),
    enabled: enabled && userId !== null,
  });
}

export function useListBankTickets(query?: TicketQuery, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<Page<BankTicketListItem>>({
    queryKey: ['tickets', 'listBankTickets', userId, query ?? null],
    queryFn: ({ signal }) => listBankTickets(http, query, signal),
    enabled: enabled && userId !== null,
  });
}

export function useListMyTickets(query?: { page?: number; page_size?: number }, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<Page<TicketListItem>>({
    queryKey: ['tickets', 'listMyTickets', userId, query ?? null],
    queryFn: ({ signal }) => listMyTickets(http, query, signal),
    enabled: enabled && userId !== null,
  });
}

export function useGetTicket(id: number | null | undefined, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<TicketDetail>({
    queryKey: ['tickets', 'getTicket', userId, id ?? null],
    queryFn: ({ signal }) => getTicket(http, id as number, signal),
    enabled: enabled && userId !== null && id != null && id > 0,
  });
}

export function useGetBankTicket(id: number | null | undefined, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<BankTicketView>({
    queryKey: ['tickets', 'getBankTicket', userId, id ?? null],
    queryFn: ({ signal }) => getBankTicket(http, id as number, signal),
    enabled: enabled && userId !== null && id != null && id > 0,
  });
}

export function useCreateTicket() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<TicketDetail, Error, { input: CreateTicketInput; idempotencyKey: string }>({
    mutationFn: ({ input, idempotencyKey }) => createTicket(http, input, idempotencyKey),
    onSuccess: (detail) => invalidateAfterTicketWrite(qc, userId, detail),
  });
}

export function useAssignTicket() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<TicketDetail, Error, { id: number; input: AssignTicketInput }>({
    mutationFn: ({ id, input }) => assignTicket(http, id, input),
    onSuccess: (detail) => invalidateAfterTicketWrite(qc, userId, detail),
  });
}

export function useTransitionTicket() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<TicketDetail, Error, { id: number; input: TransitionTicketInput }>({
    mutationFn: ({ id, input }) => transitionTicket(http, id, input),
    onSuccess: (detail) => invalidateAfterTicketWrite(qc, userId, detail),
  });
}

export function useUpdateTicket() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<TicketDetail, Error, { id: number; input: UpdateTicketInput }>({
    mutationFn: ({ id, input }) => updateTicket(http, id, input),
    onSuccess: (detail) => invalidateAfterTicketWrite(qc, userId, detail),
  });
}

export function useAddPart() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<
    TicketDetail,
    Error,
    { id: number; input: AddPartInput; idempotencyKey: string }
  >({
    mutationFn: ({ id, input, idempotencyKey }) => addPart(http, id, input, idempotencyKey),
    onSuccess: (detail) => invalidateAfterTicketWrite(qc, userId, detail),
  });
}

export function useDeletePart() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<TicketDetail, Error, { id: number; part_id: number }>({
    mutationFn: ({ id, part_id }) => deletePart(http, id, part_id),
    onSuccess: (detail) => invalidateAfterTicketWrite(qc, userId, detail),
  });
}

export function useAddPhoto() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<
    TicketDetail,
    Error,
    { id: number; input: AddPhotoInput; idempotencyKey: string }
  >({
    mutationFn: ({ id, input, idempotencyKey }) => addPhoto(http, id, input, idempotencyKey),
    onSuccess: (detail) => invalidateAfterTicketWrite(qc, userId, detail),
  });
}

export function useDeletePhoto() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<TicketDetail, Error, { id: number; file_id: number }>({
    mutationFn: ({ id, file_id }) => deletePhoto(http, id, file_id),
    onSuccess: (detail) => invalidateAfterTicketWrite(qc, userId, detail),
  });
}

export function useSignField() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<
    TicketDetail,
    Error,
    { id: number; input: SignFieldInput; idempotencyKey: string }
  >({
    mutationFn: ({ id, input, idempotencyKey }) => signField(http, id, input, idempotencyKey),
    onSuccess: (detail) => invalidateAfterTicketWrite(qc, userId, detail),
  });
}
