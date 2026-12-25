import {
  ActionIcon,
  Button,
  Card,
  Group,
  Select,
  SimpleGrid,
  Stack,
  TextInput,
  Title,
} from '@mantine/core';
import { IconX } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { listAuditQuerySchema, resolveAuditDateRange, type ListAuditQuery } from '@vpm/shared';
import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AUDIT_COLUMNS, AuditTable } from '../../components/AuditTable';
import { ErrorState } from '../../components/ErrorState';
import { ListPreferences } from '../../components/ListPreferences';
import { LoadingState } from '../../components/LoadingState';
import { extractFieldErrors } from '../../i18n/api-error';
import { useListAudit } from '../../queries/audit';
import { useListPreferences } from '../../queries/preferences';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { getAllowedAuditEntities } from './audit-entities';

const SCREEN_CODE = 'AD-05';
const DEFAULT_PAGE_SIZE = 50;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

function formatVnDateInput(date: Date): string {
  const shifted = new Date(date.getTime() + VN_OFFSET_MS);
  const yyyy = String(shifted.getUTCFullYear()).padStart(4, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function getDefaultAuditDateInputs(now: Date = new Date()): { from: string; to: string } {
  const result = resolveAuditDateRange({}, now);
  if (!result.ok) {
    return { from: '', to: '' };
  }
  const inclusiveTo = result.range.toExclusive
    ? new Date(result.range.to.getTime() - 1)
    : result.range.to;
  return {
    from: formatVnDateInput(result.range.from),
    to: formatVnDateInput(inclusiveTo),
  };
}

type AuditFilterField = 'entity' | 'entity_id' | 'user_id' | 'from' | 'to';

type ValidatedAuditQuery =
  | { ok: true; query: Partial<ListAuditQuery> }
  | { ok: false; errors: Partial<Record<AuditFilterField, string>> };

function validateAuditQuery(input: {
  page: number;
  pageSize: number;
  entity: string | null;
  entityId: string;
  userId: string;
  from: string;
  to: string;
}): ValidatedAuditQuery {
  const trimmedEntityId = input.entityId.trim();
  const trimmedUserId = input.userId.trim();
  const trimmedFrom = input.from.trim();
  const trimmedTo = input.to.trim();

  const candidate: Record<string, unknown> = {
    page: input.page,
    page_size: input.pageSize,
  };
  if (input.entity !== null) {
    candidate['entity'] = input.entity;
  }
  if (trimmedEntityId.length > 0) {
    candidate['entity_id'] = trimmedEntityId;
  }
  if (trimmedUserId.length > 0) {
    candidate['user_id'] = trimmedUserId;
  }
  if (trimmedFrom.length > 0) {
    candidate['from'] = trimmedFrom;
  }
  if (trimmedTo.length > 0) {
    candidate['to'] = trimmedTo;
  }

  const parsed = listAuditQuerySchema.safeParse(candidate);
  if (!parsed.success) {
    const errors: Partial<Record<AuditFilterField, string>> = {};
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (field === 'user_id' && !errors.user_id) {
        errors.user_id = 'audit:filters.invalidUserId';
      } else if (field === 'entity_id' && !errors.entity_id) {
        errors.entity_id = 'audit:filters.invalidEntityId';
      } else if (field === 'from' && !errors.from) {
        errors.from = 'audit:filters.invalidDate';
      } else if (field === 'to' && !errors.to) {
        errors.to = 'audit:filters.invalidDate';
      }
    }
    return { ok: false, errors };
  }

  const rangeRes = resolveAuditDateRange({
    from: parsed.data.from,
    to: parsed.data.to,
  });
  if (!rangeRes.ok) {
    return {
      ok: false,
      errors: { to: 'errors:AUDIT_RANGE_INVALID' },
    };
  }

  const normalized: Partial<ListAuditQuery> = {
    page: parsed.data.page,
    page_size: parsed.data.page_size,
  };
  if (parsed.data.entity !== undefined) {
    normalized.entity = parsed.data.entity;
  }
  if (parsed.data.entity_id !== undefined) {
    normalized.entity_id = parsed.data.entity_id;
  }
  if (parsed.data.user_id !== undefined) {
    normalized.user_id = parsed.data.user_id;
  }
  if (parsed.data.from !== undefined) {
    normalized.from = parsed.data.from;
  }
  if (parsed.data.to !== undefined) {
    normalized.to = parsed.data.to;
  }

  return { ok: true, query: normalized };
}

export function AuditLogPage() {
  const { t } = useTranslation(['audit', 'preferences', 'common', 'errors', 'ticket']);
  const { me, can } = useSession();
  const queryClient = useQueryClient();

  const canViewAuth = can('audit.view_auth');
  const allowedEntities = useMemo(() => getAllowedAuditEntities(canViewAuth), [canViewAuth]);
  const allowedFilters = useMemo(() => ({ entity: allowedEntities }) as const, [allowedEntities]);

  const prefs = useListPreferences({
    screenCode: SCREEN_CODE,
    allowedColumns: AUDIT_COLUMNS,
    allowedFilters,
    sourcesReady: true,
  });

  const [defaultDates] = useState(() => getDefaultAuditDateInputs());
  const [hasUserInteracted, setHasUserInteracted] = useState(false);
  const [prefsSettledOnce, setPrefsSettledOnce] = useState(false);
  const [initialEntityApplied, setInitialEntityApplied] = useState(false);

  const [selectedEntity, setSelectedEntity] = useState<string | null>(null);
  const [entityIdDraft, setEntityIdDraft] = useState('');
  const [appliedEntityId, setAppliedEntityId] = useState('');
  const [userIdDraft, setUserIdDraft] = useState('');
  const [appliedUserId, setAppliedUserId] = useState('');

  const [fromInput, setFromInput] = useState(defaultDates.from);
  const [toInput, setToInput] = useState(defaultDates.to);
  const [page, setPage] = useState(1);

  if (!prefs.isPending && !prefsSettledOnce) {
    setPrefsSettledOnce(true);
  }
  if (!prefs.isPending && !hasUserInteracted && !initialEntityApplied) {
    const savedEntity =
      typeof prefs.filters['entity'] === 'string' ? prefs.filters['entity'] : null;
    if (savedEntity !== null) {
      setSelectedEntity(savedEntity);
    }
    setInitialEntityApplied(true);
  }

  const activeEntity = selectedEntity;

  const validated = useMemo(
    () =>
      validateAuditQuery({
        page,
        pageSize: DEFAULT_PAGE_SIZE,
        entity: activeEntity,
        entityId: appliedEntityId,
        userId: appliedUserId,
        from: fromInput,
        to: toInput,
      }),
    [page, activeEntity, appliedEntityId, appliedUserId, fromInput, toInput],
  );

  const hasCachedAudit =
    validated.ok &&
    queryClient.getQueryData(['audit', 'listAudit', me?.id ?? null, validated.query]) !== undefined;

  // Never hide or block cached data while preferences refetch; only wait for initial preferences when cache is empty and user hasn't interacted.
  const queryReady =
    validated.ok && (hasUserInteracted || prefsSettledOnce || !prefs.isPending || hasCachedAudit);

  const auditQuery = useListAudit(validated.ok ? validated.query : undefined, queryReady);

  // Clamp out-of-range page down to the last valid page only from current settled query data (Round 2 #7).
  if (auditQuery.isSuccess && !auditQuery.isPlaceholderData && !auditQuery.isFetching) {
    const totalPages = Math.max(1, Math.ceil(auditQuery.data.total / DEFAULT_PAGE_SIZE));
    if (page > totalPages) {
      setPage(totalPages);
    }
  }

  const serverFieldErrors = useMemo(
    () => (auditQuery.isError ? extractFieldErrors(t, auditQuery.error) : {}),
    [auditQuery.isError, auditQuery.error, t],
  );

  const clientErrors = validated.ok ? {} : validated.errors;
  const fromError = clientErrors.from ? t(clientErrors.from) : serverFieldErrors['from'];
  const toError = clientErrors.to ? t(clientErrors.to) : serverFieldErrors['to'];
  const entityIdError = clientErrors.entity_id
    ? t(clientErrors.entity_id)
    : serverFieldErrors['entity_id'];
  const userIdFieldError = clientErrors.user_id
    ? t(clientErrors.user_id)
    : serverFieldErrors['user_id'];

  const entityOptions = useMemo(
    () =>
      allowedEntities.map((code) => ({
        value: code,
        label: t(`audit:entities.${code}`),
      })),
    [allowedEntities, t],
  );

  const columnOptions = useMemo(
    () =>
      AUDIT_COLUMNS.map((col) => ({
        value: col,
        label: t(`audit:columns.${col}`),
      })),
    [t],
  );

  const applyTextFilters = (e?: FormEvent) => {
    e?.preventDefault();
    setHasUserInteracted(true);
    setSelectedEntity(activeEntity);
    setAppliedEntityId(entityIdDraft);
    setAppliedUserId(userIdDraft);
    setPage(1);
  };

  const handlePageChange = (nextPage: number) => {
    setHasUserInteracted(true);
    setSelectedEntity(activeEntity);
    setPage(nextPage);
  };

  const handleClearFilters = () => {
    const freshDefaults = getDefaultAuditDateInputs();
    setHasUserInteracted(true);
    setSelectedEntity(null);
    setEntityIdDraft('');
    setAppliedEntityId('');
    setUserIdDraft('');
    setAppliedUserId('');
    setFromInput(freshDefaults.from);
    setToInput(freshDefaults.to);
    setPage(1);
  };

  const currentFiltersForPreference = useMemo<Record<string, unknown>>(() => {
    const next: Record<string, unknown> = {};
    if (activeEntity !== null) {
      next['entity'] = activeEntity;
    }
    return next;
  }, [activeEntity]);

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="center" wrap="wrap" gap="sm">
        <Title order={1}>{t('audit:title')}</Title>
        <ListPreferences
          state={prefs}
          options={columnOptions}
          filters={currentFiltersForPreference}
          onReset={handleClearFilters}
        />
      </Group>

      <Card
        style={{
          backgroundColor: tokens.colors.surface,
          borderColor: tokens.colors.border,
        }}
      >
        <form onSubmit={applyTextFilters}>
          <Stack gap="md">
            <SimpleGrid cols={{ base: 1, sm: 2, lg: 5 }} spacing="md">
              <Select
                label={t('audit:filters.entity')}
                placeholder={t('audit:filters.entityPlaceholder')}
                data={entityOptions}
                value={activeEntity}
                searchable
                onInput={() => setHasUserInteracted(true)}
                rightSection={
                  activeEntity !== null ? (
                    <ActionIcon
                      type="button"
                      variant="subtle"
                      color="gray"
                      aria-label={t('audit:filters.clearEntity')}
                      className="vpm-touch-control"
                      onClick={() => {
                        setHasUserInteracted(true);
                        setSelectedEntity(null);
                        setPage(1);
                      }}
                    >
                      <IconX size={16} aria-hidden="true" />
                    </ActionIcon>
                  ) : undefined
                }
                rightSectionPointerEvents={activeEntity !== null ? 'all' : 'none'}
                rightSectionWidth={tokens.spacing['touch-target']}
                classNames={{ input: 'vpm-touch-input' }}
                styles={{
                  input: {
                    fontSize: tokens.typography['body-lg'].fontSize,
                  },
                }}
                onChange={(val) => {
                  setHasUserInteracted(true);
                  setSelectedEntity(val);
                  setPage(1);
                }}
              />

              <TextInput
                label={t('audit:filters.entityId')}
                placeholder={t('audit:filters.entityIdPlaceholder')}
                value={entityIdDraft}
                maxLength={100}
                error={entityIdError}
                classNames={{ input: 'vpm-touch-input' }}
                styles={{
                  input: {
                    fontSize: tokens.typography['body-lg'].fontSize,
                  },
                }}
                onChange={(e) => {
                  setHasUserInteracted(true);
                  setEntityIdDraft(e.currentTarget.value);
                }}
              />

              <TextInput
                label={t('audit:filters.userId')}
                placeholder={t('audit:filters.userIdPlaceholder')}
                inputMode="numeric"
                value={userIdDraft}
                error={userIdFieldError}
                classNames={{ input: 'vpm-touch-input' }}
                styles={{
                  input: {
                    fontSize: tokens.typography['body-lg'].fontSize,
                  },
                }}
                onChange={(e) => {
                  setHasUserInteracted(true);
                  setUserIdDraft(e.currentTarget.value);
                }}
              />

              <TextInput
                type="date"
                label={t('audit:filters.from')}
                value={fromInput}
                error={fromError}
                classNames={{ input: 'vpm-touch-input' }}
                styles={{
                  input: {
                    fontSize: tokens.typography['body-lg'].fontSize,
                  },
                }}
                onChange={(e) => {
                  setHasUserInteracted(true);
                  setSelectedEntity(activeEntity);
                  setFromInput(e.currentTarget.value);
                  setPage(1);
                }}
              />

              <TextInput
                type="date"
                label={t('audit:filters.to')}
                value={toInput}
                error={toError}
                classNames={{ input: 'vpm-touch-input' }}
                styles={{
                  input: {
                    fontSize: tokens.typography['body-lg'].fontSize,
                  },
                }}
                onChange={(e) => {
                  setHasUserInteracted(true);
                  setSelectedEntity(activeEntity);
                  setToInput(e.currentTarget.value);
                  setPage(1);
                }}
              />
            </SimpleGrid>

            <Group justify="flex-end" wrap="wrap" gap="sm">
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                onClick={handleClearFilters}
              >
                {t('common:clearFilters')}
              </Button>
              <Button type="submit" className="vpm-touch-control">
                {t('audit:filters.apply')}
              </Button>
            </Group>
          </Stack>
        </form>
      </Card>

      {!validated.ok ? null : auditQuery.isPending ? (
        <LoadingState rows={8} />
      ) : auditQuery.isError ? (
        <ErrorState
          error={auditQuery.error}
          onRetry={() => {
            void auditQuery.refetch();
          }}
        />
      ) : (
        <AuditTable
          data={auditQuery.data}
          page={page}
          pageSize={DEFAULT_PAGE_SIZE}
          onPageChange={handlePageChange}
          columns={prefs.columns}
          onClear={handleClearFilters}
        />
      )}
    </Stack>
  );
}
