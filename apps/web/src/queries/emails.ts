import { useQuery } from '@tanstack/react-query';
import {
  getEmail,
  listEmails,
  type EmailDetail,
  type EmailItem,
  type ListEmailsQuery,
} from '@vpm/api-client';
import type { Page } from '@vpm/shared';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

export function useListEmails(query?: ListEmailsQuery, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<Page<EmailItem>>({
    queryKey: ['emails', 'listEmails', userId, query ?? null],
    queryFn: ({ signal }) => listEmails(http, query, signal),
    enabled: enabled && userId !== null,
  });
}

export function useGetEmail(id: number | null | undefined, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<EmailDetail>({
    queryKey: ['emails', 'getEmail', userId, id ?? null],
    queryFn: ({ signal }) => getEmail(http, id as number, signal),
    enabled: enabled && userId !== null && id != null && id > 0,
  });
}
