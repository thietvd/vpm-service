import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  approveTicket,
  listApprovals,
  listBankApprovals,
  rejectBankTicket,
  rejectTicket,
  saveReviewComment,
  signBank,
  type ApproveTicketInput,
  type BankTicketListItem,
  type BankTicketView,
  type RejectBankTicketInput,
  type RejectTicketInput,
  type SaveReviewCommentInput,
  type SignBankInput,
  type TicketDetail,
  type TicketListItem,
} from '@vpm/api-client';
import type { Page } from '@vpm/shared';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

async function invalidateAfterApprovalWrite(
  qc: ReturnType<typeof useQueryClient>,
  userId: number | null,
  detail: TicketDetail,
): Promise<void> {
  qc.setQueryData(['tickets', 'getTicket', userId, detail.id], detail);
  await Promise.all([
    qc.invalidateQueries({ queryKey: ['approvals', 'listApprovals'] }),
    qc.invalidateQueries({ queryKey: ['tickets', 'listTickets'] }),
    qc.invalidateQueries({ queryKey: ['tickets', 'listMyTickets'] }),
    qc.invalidateQueries({ queryKey: ['dashboard'] }),
    qc.invalidateQueries({ queryKey: ['reports'] }),
  ]);
}

async function cleanupAfterBankAction(
  qc: ReturnType<typeof useQueryClient>,
  userId: number | null,
  ticketId: number,
): Promise<void> {
  // Sau ký ngân hàng hoặc ngân hàng trả lại, ngừng truy vấn chi tiết trước khi xóa cache của ticket, chỉ làm mới danh sách.
  await qc.cancelQueries({ queryKey: ['tickets', 'getBankTicket', userId, ticketId] });
  qc.removeQueries({ queryKey: ['tickets', 'getBankTicket', userId, ticketId] });
  await Promise.all([
    qc.invalidateQueries({ queryKey: ['approvals', 'listBankApprovals'] }),
    qc.invalidateQueries({ queryKey: ['tickets', 'listBankTickets'] }),
  ]);
}

export function useListApprovals(query?: { page?: number; page_size?: number }, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<Page<TicketListItem>>({
    queryKey: ['approvals', 'listApprovals', userId, query ?? null],
    queryFn: ({ signal }) => listApprovals(http, query, signal),
    enabled: enabled && userId !== null,
  });
}

export function useListBankApprovals(
  query?: { page?: number; page_size?: number },
  enabled = true,
) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<Page<BankTicketListItem>>({
    queryKey: ['approvals', 'listBankApprovals', userId, query ?? null],
    queryFn: ({ signal }) => listBankApprovals(http, query, signal),
    enabled: enabled && userId !== null,
  });
}

export function useSignBank() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<
    BankTicketView,
    Error,
    { id: number; input: SignBankInput; idempotencyKey: string }
  >({
    mutationFn: ({ id, input, idempotencyKey }) => signBank(http, id, input, idempotencyKey),
    onSuccess: (_data, variables) => cleanupAfterBankAction(qc, userId, variables.id),
  });
}

export function useApproveTicket() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<TicketDetail, Error, { id: number; input: ApproveTicketInput }>({
    mutationFn: ({ id, input }) => approveTicket(http, id, input),
    onSuccess: (detail) => invalidateAfterApprovalWrite(qc, userId, detail),
  });
}

export function useSaveReviewComment() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<TicketDetail, Error, { id: number; input: SaveReviewCommentInput }>({
    mutationFn: ({ id, input }) => saveReviewComment(http, id, input),
    onSuccess: (detail) => invalidateAfterApprovalWrite(qc, userId, detail),
  });
}

export function useRejectTicket() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<TicketDetail, Error, { id: number; input: RejectTicketInput }>({
    mutationFn: ({ id, input }) => rejectTicket(http, id, input),
    onSuccess: (detail) => invalidateAfterApprovalWrite(qc, userId, detail),
  });
}

export function useRejectBankTicket() {
  const qc = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useMutation<BankTicketView, Error, { id: number; input: RejectBankTicketInput }>({
    mutationFn: ({ id, input }) => rejectBankTicket(http, id, input),
    onSuccess: (_data, variables) => cleanupAfterBankAction(qc, userId, variables.id),
  });
}
