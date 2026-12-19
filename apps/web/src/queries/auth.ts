import { queryClient } from './query-client';

export async function invalidateSelfAccountQueries(): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['org', 'listUsers'] }),
    queryClient.invalidateQueries({ queryKey: ['org', 'getUser'] }),
    queryClient.invalidateQueries({ queryKey: ['org', 'listCandidates'] }),
    queryClient.invalidateQueries({ queryKey: ['audit'] }),
  ]);
}
