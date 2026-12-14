import { useQuery } from '@tanstack/react-query';
import { getWidget, type WidgetName, type WidgetResult } from '@vpm/api-client';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

export function useGetWidget(
  name: WidgetName,
  opts?: { enabled?: boolean; refetchInterval?: number | false },
) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<WidgetResult>({
    queryKey: ['dashboard', 'getWidget', userId, name],
    queryFn: ({ signal }) => getWidget(http, name, signal),
    enabled: (opts?.enabled ?? true) && userId !== null,
    refetchInterval: opts?.refetchInterval ?? false,
  });
}
