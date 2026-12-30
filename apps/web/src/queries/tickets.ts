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
import { rejectStaleError, StaleScopeError } from './scoped-write';

/**
 * Mọi lệnh ghi trả về chi tiết phiếu: ghi chi tiết vào cache rồi làm mới các danh sách.
 * Kết quả quá phạm vi không được ra khỏi hook: phạm vi đổi trước khi lệnh về, hoặc trong lúc làm mới, thì
 * ném lỗi, để nơi gọi không gửi lệnh kế tiếp hay hiện dữ liệu của phạm vi cũ.
 */
function useTicketWrite<TVariables>(mutationFn: (variables: TVariables) => Promise<TicketDetail>) {
  const qc = useQueryClient();
  const { me, getScopeGeneration } = useSession();
  const userId = me?.id ?? null;
  return useMutation<TicketDetail, Error, TVariables, number>({
    mutationFn: rejectStaleError(getScopeGeneration, mutationFn),
    onMutate: () => getScopeGeneration(),
    onSuccess: async (detail, _variables, scopeAtSend) => {
      if (scopeAtSend !== getScopeGeneration()) throw new StaleScopeError();
      qc.setQueryData(['tickets', 'getTicket', userId, detail.id], detail);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['tickets', 'listTickets'] }),
        qc.invalidateQueries({ queryKey: ['tickets', 'listMyTickets'] }),
        qc.invalidateQueries({ queryKey: ['approvals', 'listApprovals'] }),
        qc.invalidateQueries({ queryKey: ['dashboard'] }),
        qc.invalidateQueries({ queryKey: ['reports'] }),
      ]);
      if (scopeAtSend !== getScopeGeneration()) throw new StaleScopeError();
    },
  });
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
  return useTicketWrite<{ input: CreateTicketInput; idempotencyKey: string }>(
    ({ input, idempotencyKey }) => createTicket(http, input, idempotencyKey),
  );
}

export function useAssignTicket() {
  return useTicketWrite<{ id: number; input: AssignTicketInput }>(({ id, input }) =>
    assignTicket(http, id, input),
  );
}

export function useTransitionTicket() {
  return useTicketWrite<{ id: number; input: TransitionTicketInput }>(({ id, input }) =>
    transitionTicket(http, id, input),
  );
}

export function useUpdateTicket() {
  return useTicketWrite<{ id: number; input: UpdateTicketInput }>(({ id, input }) =>
    updateTicket(http, id, input),
  );
}

export function useAddPart() {
  return useTicketWrite<{ id: number; input: AddPartInput; idempotencyKey: string }>(
    ({ id, input, idempotencyKey }) => addPart(http, id, input, idempotencyKey),
  );
}

export function useDeletePart() {
  return useTicketWrite<{ id: number; part_id: number }>(({ id, part_id }) =>
    deletePart(http, id, part_id),
  );
}

export function useAddPhoto() {
  return useTicketWrite<{ id: number; input: AddPhotoInput; idempotencyKey: string }>(
    ({ id, input, idempotencyKey }) => addPhoto(http, id, input, idempotencyKey),
  );
}

export function useDeletePhoto() {
  return useTicketWrite<{ id: number; file_id: number }>(({ id, file_id }) =>
    deletePhoto(http, id, file_id),
  );
}

export function useSignField() {
  return useTicketWrite<{ id: number; input: SignFieldInput; idempotencyKey: string }>(
    ({ id, input, idempotencyKey }) => signField(http, id, input, idempotencyKey),
  );
}
