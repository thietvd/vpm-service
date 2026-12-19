import { Button, Card, Group, Select, SimpleGrid, Stack, TextInput, Title } from '@mantine/core';
import { resolveAuditDateRange, type ListAuditQuery } from '@vpm/shared';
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
const PG_INT_MAX = 2_147_483_647;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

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

type DateValidationResult =
  | { ok: true; from?: string; to?: string }
  | {
      ok: false;
      field: 'from' | 'to';
      errorKey: 'errors:AUDIT_RANGE_INVALID' | 'audit:filters.invalidDate';
    };

function validateDateInputs(fromRaw: string, toRaw: string): DateValidationResult {
  const from = fromRaw.trim();
  const to = toRaw.trim();

  if (from.length > 0 && !DATE_ONLY_RE.test(from)) {
    return { ok: false, field: 'from', errorKey: 'audit:filters.invalidDate' };
  }
  if (to.length > 0 && !DATE_ONLY_RE.test(to)) {
    return { ok: false, field: 'to', errorKey: 'audit:filters.invalidDate' };
  }

  try {
    const res = resolveAuditDateRange({
      ...(from.length > 0 ? { from } : {}),
      ...(to.length > 0 ? { to } : {}),
    });
    if (!res.ok) {
      return { ok: false, field: 'to', errorKey: 'errors:AUDIT_RANGE_INVALID' };
    }
    return {
      ok: true,
      ...(from.length > 0 ? { from } : {}),
      ...(to.length > 0 ? { to } : {}),
    };
  } catch {
    // Non-existent calendar date (e.g. 2026-02-30) throws RangeError in resolveAuditDateRange
    try {
      if (from.length > 0) {
        resolveAuditDateRange({ from });
      }
    } catch {
      return { ok: false, field: 'from', errorKey: 'audit:filters.invalidDate' };
    }
    return { ok: false, field: 'to', errorKey: 'audit:filters.invalidDate' };
  }
}

function parseUserIdInput(raw: string): { ok: true; value?: number } | { ok: false } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true };
  }
  if (!POSITIVE_INT_RE.test(trimmed)) {
    return { ok: false };
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < 1 || num > PG_INT_MAX) {
    return { ok: false };
  }
  return { ok: true, value: num };
}

export function AuditLogPage() {
  const { t } = useTranslation(['audit', 'preferences', 'common', 'errors', 'ticket']);
  const { can } = useSession();

  const canViewAuth = can('audit.view_auth');
  const allowedEntities = useMemo(() => getAllowedAuditEntities(canViewAuth), [canViewAuth]);
  const allowedFilters = useMemo(() => ({ entity: allowedEntities }) as const, [allowedEntities]);

  const prefs = useListPreferences({
    screenCode: SCREEN_CODE,
    allowedColumns: AUDIT_COLUMNS,
    allowedFilters,
  });

  const [defaultDates] = useState(() => getDefaultAuditDateInputs());
  const [hasUserInteracted, setHasUserInteracted] = useState(false);

  const [selectedEntity, setSelectedEntity] = useState<string | null>(null);
  const [entityIdDraft, setEntityIdDraft] = useState('');
  const [appliedEntityId, setAppliedEntityId] = useState<string | undefined>(undefined);
  const [userIdDraft, setUserIdDraft] = useState('');
  const [appliedUserId, setAppliedUserId] = useState<number | undefined>(undefined);
  const [userIdError, setUserIdError] = useState(false);

  const [fromInput, setFromInput] = useState(defaultDates.from);
  const [toInput, setToInput] = useState(defaultDates.to);
  const [page, setPage] = useState(1);

  const savedEntity = typeof prefs.filters['entity'] === 'string' ? prefs.filters['entity'] : null;
  const activeEntity = hasUserInteracted ? selectedEntity : savedEntity;

  const dateValidation = useMemo(
    () => validateDateInputs(fromInput, toInput),
    [fromInput, toInput],
  );

  const auditQueryParams = useMemo<Partial<ListAuditQuery>>(() => {
    const query: Partial<ListAuditQuery> = {
      page,
      page_size: DEFAULT_PAGE_SIZE,
    };
    if (activeEntity !== null) {
      query.entity = activeEntity;
    }
    if (appliedEntityId !== undefined) {
      query.entity_id = appliedEntityId;
    }
    if (appliedUserId !== undefined) {
      query.user_id = appliedUserId;
    }
    if (dateValidation.ok) {
      if (dateValidation.from !== undefined) {
        query.from = dateValidation.from;
      }
      if (dateValidation.to !== undefined) {
        query.to = dateValidation.to;
      }
    }
    return query;
  }, [page, activeEntity, appliedEntityId, appliedUserId, dateValidation]);

  const queryReady = dateValidation.ok && !userIdError && (hasUserInteracted || !prefs.isPending);

  const auditQuery = useListAudit(auditQueryParams, queryReady);

  const serverFieldErrors = useMemo(
    () => (auditQuery.isError ? extractFieldErrors(t, auditQuery.error) : {}),
    [auditQuery.isError, auditQuery.error, t],
  );

  const fromError =
    !dateValidation.ok && dateValidation.field === 'from'
      ? t(dateValidation.errorKey)
      : serverFieldErrors['from'];

  const toError =
    !dateValidation.ok && dateValidation.field === 'to'
      ? t(dateValidation.errorKey)
      : serverFieldErrors['to'];

  const userIdFieldError = userIdError
    ? t('audit:filters.invalidUserId')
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

    const parsedUserId = parseUserIdInput(userIdDraft);
    if (!parsedUserId.ok) {
      setUserIdError(true);
      return;
    }
    setUserIdError(false);

    const trimmedEntityId = entityIdDraft.trim().slice(0, 100);
    setAppliedEntityId(trimmedEntityId.length > 0 ? trimmedEntityId : undefined);
    setAppliedUserId(parsedUserId.value);
    setPage(1);
  };

  const handleClearFilters = () => {
    const freshDefaults = getDefaultAuditDateInputs();
    setHasUserInteracted(true);
    setSelectedEntity(null);
    setEntityIdDraft('');
    setAppliedEntityId(undefined);
    setUserIdDraft('');
    setAppliedUserId(undefined);
    setUserIdError(false);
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
                clearable
                searchable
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
                classNames={{ input: 'vpm-touch-input' }}
                styles={{
                  input: {
                    fontSize: tokens.typography['body-lg'].fontSize,
                  },
                }}
                onChange={(e) => {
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
                  const val = e.currentTarget.value;
                  setUserIdDraft(val);
                  if (userIdError && parseUserIdInput(val).ok) {
                    setUserIdError(false);
                  }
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

      {!dateValidation.ok || userIdError ? null : auditQuery.isPending ? (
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
          onPageChange={setPage}
          columns={prefs.columns}
        />
      )}
    </Stack>
  );
}
