import type { QueryClient, UseQueryResult } from '@tanstack/react-query';
import {
  getEmailHealth,
  getEmailMessage,
  getEmailSource,
  listEmailMessages,
} from '@vpm/api-client';
import type {
  EmailDetailDto,
  EmailHealthDto,
  EmailListItemDto,
  EmailSourceDto,
  ListEmailMessagesQuery,
  Page,
} from '@vpm/shared';
import { http } from '../api/http';
import { useSessionReady } from '../session/useSessionReady';
import { useScopedQuery } from './scoped-query';

export const mailboxKeys = {
  list: (userId: number | null, query?: Partial<ListEmailMessagesQuery>) =>
    ['mailbox', 'list', userId, query ?? null] as const,
  detail: (userId: number | null, id: number | null) => ['mailbox', 'detail', userId, id] as const,
  source: (userId: number | null, id: number | null) => ['mailbox', 'source', userId, id] as const,
  health: (userId: number | null) => ['mailbox', 'health', userId] as const,
};

const HEALTH_REFRESH_MS = 60_000;

export function useListEmailMessages(
  query?: Partial<ListEmailMessagesQuery>,
  enabled = true,
): UseQueryResult<Page<EmailListItemDto>, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<Page<EmailListItemDto>>({
    queryKey: mailboxKeys.list(userId, query),
    ready,
    isReadyNow,
    queryFn: (signal) => listEmailMessages(http, query, signal),
    enabled,
  });
}

export function useEmailMessage(
  id: number | null,
  enabled = true,
): UseQueryResult<EmailDetailDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<EmailDetailDto>({
    queryKey: mailboxKeys.detail(userId, id),
    ready,
    isReadyNow,
    queryFn: (signal) => {
      if (id === null) {
        throw new Error('Invalid email id');
      }
      return getEmailMessage(http, id, signal);
    },
    enabled: enabled && id !== null,
  });
}

/** The original mail is personal data: it leaves the cache as soon as nothing shows it. */
export function useEmailSource(
  id: number | null,
  enabled = true,
): UseQueryResult<EmailSourceDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<EmailSourceDto>({
    queryKey: mailboxKeys.source(userId, id),
    ready,
    isReadyNow,
    queryFn: (signal) => {
      if (id === null) {
        throw new Error('Invalid email id');
      }
      return getEmailSource(http, id, signal);
    },
    enabled: enabled && id !== null,
    gcTime: 0,
  });
}

/** Counts for the monitoring screen, read again every minute while the tab is open. */
export function useEmailHealth(enabled = true): UseQueryResult<EmailHealthDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email_template.manage' });
  return useScopedQuery<EmailHealthDto>({
    queryKey: mailboxKeys.health(userId),
    ready,
    isReadyNow,
    queryFn: (signal) => getEmailHealth(http, signal),
    enabled,
    refetchInterval: HEALTH_REFRESH_MS,
  });
}

/** Removes one mail from the cache. Cancels first, so a late answer cannot put it back. */
export async function dropEmail(
  queryClient: QueryClient,
  userId: number | null,
  id: number,
): Promise<void> {
  const keys = [mailboxKeys.detail(userId, id), mailboxKeys.source(userId, id)];
  await Promise.all(keys.map((queryKey) => queryClient.cancelQueries({ queryKey, exact: true })));
  for (const queryKey of keys) {
    queryClient.removeQueries({ queryKey, exact: true });
  }
}
