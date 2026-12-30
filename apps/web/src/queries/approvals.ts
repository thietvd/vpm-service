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

/**
 * Mọi lệnh duyệt trả về chi tiết phiếu: ghi chi tiết vào cache rồi làm mới các danh sách.
 * Gửi ở phạm vi cũ mà về khi phạm vi đã đổi thì bỏ kết quả: khóa cache chỉ có mã người, ghi vào thì màn
 * của phạm vi mới đọc phải dữ liệu cũ.
 */
function useApprovalWrite<TVariables>(
  mutationFn: (variables: TVariables) => Promise<TicketDetail>,
) {
  const qc = useQueryClient();
  const { me, getScopeGeneration } = useSession();
  const userId = me?.id ?? null;
  return useMutation<TicketDetail, Error, TVariables, number>({
    mutationFn,
    onMutate: () => getScopeGeneration(),
    onSuccess: async (detail, _variables, scopeAtSend) => {
      if (scopeAtSend !== getScopeGeneration()) return;
      qc.setQueryData(['tickets', 'getTicket', userId, detail.id], detail);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['approvals', 'listApprovals'] }),
        qc.invalidateQueries({ queryKey: ['tickets', 'listTickets'] }),
        qc.invalidateQueries({ queryKey: ['tickets', 'listMyTickets'] }),
        qc.invalidateQueries({ queryKey: ['dashboard'] }),
        qc.invalidateQueries({ queryKey: ['reports'] }),
      ]);
    },
  });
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
  return useApprovalWrite<{ id: number; input: ApproveTicketInput }>(({ id, input }) =>
    approveTicket(http, id, input),
  );
}

export function useSaveReviewComment() {
  return useApprovalWrite<{ id: number; input: SaveReviewCommentInput }>(({ id, input }) =>
    saveReviewComment(http, id, input),
  );
}

export function useRejectTicket() {
  return useApprovalWrite<{ id: number; input: RejectTicketInput }>(({ id, input }) =>
    rejectTicket(http, id, input),
  );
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
