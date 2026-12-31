import type { UseQueryResult } from '@tanstack/react-query';
import {
  getEmailTemplate,
  listEmailTemplates,
  reprocessTemplateEmails,
  setEmailTemplateMode,
  updateEmailTemplate,
} from '@vpm/api-client';
import type { EmailMode, EmailTemplateDto, UpdateEmailTemplateInput } from '@vpm/shared';
import { useCallback } from 'react';
import { http } from '../api/http';
import { useSessionReady } from '../session/useSessionReady';
import type { CustomerWriteBase } from './customers';
import { useScopedQuery } from './scoped-query';
import {
  acknowledgeScopedReload,
  runScopedWrite,
  useScopedWrite,
  useScopedWriteState,
  type ScopedWriteResult,
} from './scoped-write';

export const emailTemplatesKeys = {
  list: (userId: number | null) => ['emailTemplates', 'list', userId] as const,
  detail: (userId: number | null, id: number | null) =>
    ['emailTemplates', 'detail', userId, id] as const,
};

/** Ba lệnh ghi của một mẫu dùng chung khóa này. */
export const templateLockId = (id: number) => `email-template:${id}` as const;

export const TEMPLATE_CANCEL_KEYS = [['emailTemplates']] as const;

/** Có `mailbox` vì đổi chế độ làm đổi các thao tác được phép trên thư. */
export const TEMPLATE_INVALIDATION_KEYS = [['emailTemplates'], ['mailbox'], ['audit']] as const;

const PERMISSION = 'email_template.manage';

export function useListEmailTemplates(enabled = true): UseQueryResult<EmailTemplateDto[], Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: PERMISSION });
  return useScopedQuery<EmailTemplateDto[]>({
    queryKey: emailTemplatesKeys.list(userId),
    ready,
    isReadyNow,
    queryFn: (signal) => listEmailTemplates(http, signal),
    enabled,
  });
}

export function useEmailTemplate(
  id: number | null,
  enabled = true,
): UseQueryResult<EmailTemplateDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: PERMISSION });
  return useScopedQuery<EmailTemplateDto>({
    queryKey: emailTemplatesKeys.detail(userId, id),
    ready,
    isReadyNow,
    queryFn: (signal) => {
      if (id === null) {
        throw new Error('INVALID_EMAIL_TEMPLATE_ID');
      }
      return getEmailTemplate(http, id, signal);
    },
    enabled: enabled && id !== null,
  });
}

export interface EmailTemplateMutationsHandle extends CustomerWriteBase {
  update: (params: {
    input: UpdateEmailTemplateInput;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<EmailTemplateDto>>;
  setMode: (params: {
    input: { base_version: number; mode: EmailMode };
    expectedScope: number;
  }) => Promise<ScopedWriteResult<EmailTemplateDto>>;
  reprocess: (params: {
    input: { from: string; to: string };
    expectedScope: number;
  }) => Promise<ScopedWriteResult<{ queued: number }>>;
}

export function useEmailTemplateMutations(id: number): EmailTemplateMutationsHandle {
  const lockId = templateLockId(id);
  const { userId, isReadyNow } = useSessionReady({ permission: PERMISSION });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const syncState = useScopedWriteState(userId, scopeGenAtRender, lockId);

  const write = useCallback(
    async <T>(expectedScope: number, request: () => Promise<T>): Promise<ScopedWriteResult<T>> => {
      const result = await runScopedWrite<T>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId,
        cancelKeys: TEMPLATE_CANCEL_KEYS,
        invalidateKeys: TEMPLATE_INVALIDATION_KEYS,
        refreshSession: 'never',
        request,
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId, lockId],
  );

  const acknowledgeReload = useCallback(
    (expectedScope: number) => acknowledgeScopedReload(userId, expectedScope, lockId),
    [userId, lockId],
  );
  const update = useCallback<EmailTemplateMutationsHandle['update']>(
    ({ input, expectedScope }) => write(expectedScope, () => updateEmailTemplate(http, id, input)),
    [write, id],
  );
  const setMode = useCallback<EmailTemplateMutationsHandle['setMode']>(
    ({ input, expectedScope }) => write(expectedScope, () => setEmailTemplateMode(http, id, input)),
    [write, id],
  );
  const reprocess = useCallback<EmailTemplateMutationsHandle['reprocess']>(
    ({ input, expectedScope }) =>
      write(expectedScope, () => reprocessTemplateEmails(http, id, input)),
    [write, id],
  );

  return { deps, scopeGenAtRender, syncState, acknowledgeReload, update, setMode, reprocess };
}
