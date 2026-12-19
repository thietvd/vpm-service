import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { listAudit } from '@vpm/api-client';
import type { AuditLogDto, ListAuditQuery, Page } from '@vpm/shared';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

export const auditKeys = {
  listAudit: (userId: number | null, query?: Partial<ListAuditQuery>) =>
    ['audit', 'listAudit', userId, query ?? null] as const,
};

export function useListAudit(
  query?: Partial<ListAuditQuery>,
  enabled = true,
): UseQueryResult<Page<AuditLogDto>, Error> {
  const { me, status, isLoggingOut, isRevalidating, can, getScopeGeneration } = useSession();
  const userId = me?.id ?? null;
  const sessionReady =
    status === 'authenticated' &&
    me !== null &&
    !me.must_change_password &&
    !isLoggingOut &&
    !isRevalidating &&
    can('audit.view');

  return useQuery<Page<AuditLogDto>, Error>({
    queryKey: auditKeys.listAudit(userId, query),
    queryFn: async ({ signal }) => {
      const expectedScope = getScopeGeneration();
      const result = await listAudit(http, query, signal);
      if (signal.aborted || getScopeGeneration() !== expectedScope) {
        throw new DOMException('Aborted', 'AbortError');
      }
      return result;
    },
    enabled: enabled && sessionReady,
  });
}
