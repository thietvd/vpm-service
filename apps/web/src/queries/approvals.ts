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
import { rejectStaleError, StaleScopeError } from './scoped-write';

/**
 * Mọi lệnh duyệt trả về chi tiết phiếu: ghi chi tiết vào cache rồi làm mới các danh sách.
 * Kết quả quá phạm vi không được ra khỏi hook: phạm vi đổi trước khi lệnh về, hoặc trong lúc làm mới, thì
 * ném lỗi, để nơi gọi không gửi lệnh kế tiếp hay hiện dữ liệu của phạm vi cũ.
 */
function useApprovalWrite<TVariables>(
  mutationFn: (variables: TVariables) => Promise<TicketDetail>,
) {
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
        qc.invalidateQueries({ queryKey: ['approvals', 'listApprovals'] }),
        qc.invalidateQueries({ queryKey: ['tickets', 'listTickets'] }),
        qc.invalidateQueries({ queryKey: ['tickets', 'listMyTickets'] }),
        qc.invalidateQueries({ queryKey: ['dashboard'] }),
        qc.invalidateQueries({ queryKey: ['reports'] }),
      ]);
      if (scopeAtSend !== getScopeGeneration()) throw new StaleScopeError();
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

/** Như `useApprovalWrite`, nhưng ngân hàng chỉ xóa chi tiết của mình, không ghi kết quả vào cache. */
function useBankWrite<TVariables extends { id: number }>(
  mutationFn: (variables: TVariables) => Promise<BankTicketView>,
) {
  const qc = useQueryClient();
  const { me, getScopeGeneration } = useSession();
  const userId = me?.id ?? null;
  return useMutation<BankTicketView, Error, TVariables, number>({
    mutationFn: rejectStaleError(getScopeGeneration, mutationFn),
    onMutate: () => getScopeGeneration(),
    onSuccess: async (_view, { id }, scopeAtSend) => {
      if (scopeAtSend !== getScopeGeneration()) throw new StaleScopeError();
      await cleanupAfterBankAction(qc, userId, id);
      if (scopeAtSend !== getScopeGeneration()) throw new StaleScopeError();
    },
  });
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
  return useBankWrite<{ id: number; input: SignBankInput; idempotencyKey: string }>(
    ({ id, input, idempotencyKey }) => signBank(http, id, input, idempotencyKey),
  );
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
  return useBankWrite<{ id: number; input: RejectBankTicketInput }>(({ id, input }) =>
    rejectBankTicket(http, id, input),
  );
}
