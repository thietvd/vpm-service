import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconCheck, IconPlus, IconTrash, IconX } from '@tabler/icons-react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import { CATALOG_GROUPS, type CatalogGroup, type CatalogItemDto } from '@vpm/shared';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { ListPreferences, type ListPreferenceOption } from '../../components/ListPreferences';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import { useListCatalog } from '../../queries/org';
import { useListPreferences } from '../../queries/preferences';
import { usePendingCatalogGroups, useUpsertCatalog } from '../../queries/settings';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import {
  buildCatalogUpsert,
  canAddCatalogCode,
  CATALOG_MAX_ITEMS,
  catalogParentOptions,
  createCatalogDraft,
  hasParentGroup,
  type CatalogDraftRow,
  type CatalogFieldError,
  type CatalogRowErrors,
} from './catalog-form';

const SCREEN_CODE = 'AD-03';
const ADMIN_CATALOG_QUERY = { include_inactive: true } as const;
const EMPTY_CATALOG_ITEMS: readonly CatalogItemDto[] = [];
const EMPTY_ALLOWED_FILTERS = {} as const;
const EMPTY_FILTERS: Record<string, unknown> = {};

const CATALOG_GROUP_LIST = Object.keys(CATALOG_GROUPS) as CatalogGroup[];
const DEFAULT_GROUP: CatalogGroup = CATALOG_GROUP_LIST[0] ?? 'EQUIPMENT_STATUS';

export const ALWAYS_VISIBLE_CATALOG_COLUMNS = ['code', 'label_vi', 'label_en'] as const;
export const OPTIONAL_CATALOG_COLUMNS = ['parent_code', 'sort', 'active'] as const;

export const CATALOG_COLUMNS = [
  'code',
  'parent_code',
  'label_vi',
  'label_en',
  'sort',
  'active',
] as const;

export type CatalogColumn = (typeof CATALOG_COLUMNS)[number];

type CatalogFieldName = keyof CatalogRowErrors;
type ServerRowErrors = Record<string, Partial<Record<CatalogFieldName, unknown>>>;

interface QueryBaseline {
  dataCount: number;
  errorCount: number;
}

function readCatalogBaseline(
  queryClient: QueryClient,
  userId: number | null,
  group: string,
): QueryBaseline {
  if (userId === null) {
    return { dataCount: 0, errorCount: 0 };
  }
  const state = queryClient.getQueryState([
    'org',
    'listCatalog',
    userId,
    group,
    ADMIN_CATALOG_QUERY,
  ]);
  return {
    dataCount: state?.dataUpdateCount ?? 0,
    errorCount: state?.errorUpdateCount ?? 0,
  };
}

function catalogItemIdFromKey(key: string): string {
  return key.startsWith('id:') ? key.slice(3) : '';
}

export function CatalogPage() {
  const { t, i18n } = useTranslation(['settings', 'errors', 'common']);
  const queryClient = useQueryClient();
  const { me, getScopeGeneration } = useSession();
  const userId = me?.id ?? null;
  const isDesktop = useMediaQuery('(min-width: 48em)', false, {
    getInitialValueInEffect: false,
  });

  const [activeGroup, setActiveGroup] = useState<CatalogGroup>(DEFAULT_GROUP);
  const [selectionSeq, setSelectionSeq] = useState(0);
  const [groupBaseline, setGroupBaseline] = useState<QueryBaseline>(() =>
    readCatalogBaseline(queryClient, userId, DEFAULT_GROUP),
  );
  const [parentBaseline, setParentBaseline] = useState<QueryBaseline>(() =>
    hasParentGroup(DEFAULT_GROUP)
      ? readCatalogBaseline(queryClient, userId, 'EQUIPMENT_LINE')
      : { dataCount: 0, errorCount: 0 },
  );

  const [loaded, setLoaded] = useState<CatalogItemDto[] | null>(null);
  const [draft, setDraft] = useState<CatalogDraftRow[] | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, CatalogRowErrors>>({});
  const [serverRowErrors, setServerRowErrors] = useState<ServerRowErrors>({});
  const [formError, setFormError] = useState<'too_many' | null>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [saveSucceeded, setSaveSucceeded] = useState(false);
  const [savingSelectionSeq, setSavingSelectionSeq] = useState<number | null>(null);

  const initializedSeqRef = useRef<number | null>(null);
  const selectionSeqRef = useRef<number>(0);
  const activeGroupRef = useRef<CatalogGroup>(activeGroup);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const nextNewRowSeqRef = useRef(1);

  useEffect(() => {
    activeGroupRef.current = activeGroup;
  }, [activeGroup]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const needsParents = hasParentGroup(activeGroup);
  const extensible = canAddCatalogCode(activeGroup);

  // A new selection must read after its previous PUT, including a failed PUT.
  // Keep the original selection subscribed for the normal post-save refresh.
  const pendingGroups = usePendingCatalogGroups();
  const waitingForWrite = loaded === null && pendingGroups.includes(activeGroup);
  const catalogQuery = useListCatalog(activeGroup, ADMIN_CATALOG_QUERY, !waitingForWrite);
  const parentQuery = useListCatalog('EQUIPMENT_LINE', ADMIN_CATALOG_QUERY, needsParents);
  const upsertMutation = useUpsertCatalog();

  useEffect(() => {
    if (!waitingForWrite) return;
    // A shared read started before the PUT settled must not become the next draft.
    void queryClient.cancelQueries({
      queryKey: ['org', 'listCatalog', userId, activeGroup, ADMIN_CATALOG_QUERY],
      exact: true,
    });
  }, [waitingForWrite, queryClient, userId, activeGroup]);

  const prefs = useListPreferences({
    screenCode: SCREEN_CODE,
    allowedColumns: OPTIONAL_CATALOG_COLUMNS,
    allowedFilters: EMPTY_ALLOWED_FILTERS,
  });

  const hasNewRow = useMemo(() => Boolean(draft?.some((row) => row.isNew)), [draft]);

  const hasFieldErrorInAnyRow = useMemo(() => {
    const errored = new Set<CatalogFieldName>();
    for (const errs of Object.values(rowErrors)) {
      for (const field of Object.keys(errs) as CatalogFieldName[]) {
        if (errs[field]) {
          errored.add(field);
        }
      }
    }
    for (const errs of Object.values(serverRowErrors)) {
      for (const field of Object.keys(errs) as CatalogFieldName[]) {
        if (errs[field] !== undefined) {
          errored.add(field);
        }
      }
    }
    return errored;
  }, [rowErrors, serverRowErrors]);

  const visibleColumns = useMemo<CatalogColumn[]>(() => {
    const preferred = new Set(prefs.columns);
    const showParent =
      needsParents &&
      (preferred.has('parent_code') || hasNewRow || hasFieldErrorInAnyRow.has('parent_code'));
    const showSort = preferred.has('sort') || hasNewRow || hasFieldErrorInAnyRow.has('sort');
    const showActive = preferred.has('active') || hasNewRow;

    const cols: CatalogColumn[] = ['code'];
    if (showParent) {
      cols.push('parent_code');
    }
    cols.push('label_vi', 'label_en');
    if (showSort) {
      cols.push('sort');
    }
    if (showActive) {
      cols.push('active');
    }
    return cols;
  }, [prefs.columns, needsParents, hasNewRow, hasFieldErrorInAnyRow]);

  const columnOptions = useMemo<readonly ListPreferenceOption[]>(
    () =>
      OPTIONAL_CATALOG_COLUMNS.map((col) => ({
        value: col,
        label: t(`settings:catalog.columns.${col}`),
      })),
    [t],
  );

  const groupOptions = useMemo(
    () =>
      CATALOG_GROUP_LIST.map((group) => ({
        value: group,
        label: t(`settings:catalog.groups.${group}`),
      })),
    [t],
  );

  // Subscribe to update timestamps so TanStack Query re-renders even when fresh GET data
  // is structurally identical to pre-existing cached data.
  const groupUpdatedAt = catalogQuery.dataUpdatedAt;
  const groupErrorUpdatedAt = catalogQuery.errorUpdatedAt;
  const parentUpdatedAt = parentQuery.dataUpdatedAt;
  const parentErrorUpdatedAt = parentQuery.errorUpdatedAt;
  void groupErrorUpdatedAt;
  void parentUpdatedAt;
  void parentErrorUpdatedAt;

  const currentGroupCounts = readCatalogBaseline(queryClient, userId, activeGroup);
  const currentParentCounts = needsParents
    ? readCatalogBaseline(queryClient, userId, 'EQUIPMENT_LINE')
    : { dataCount: 0, errorCount: 0 };

  const groupFreshSuccess =
    !waitingForWrite &&
    !catalogQuery.isFetching &&
    catalogQuery.data !== undefined &&
    !catalogQuery.isError &&
    currentGroupCounts.dataCount > groupBaseline.dataCount;

  const groupFreshError =
    !waitingForWrite &&
    catalogQuery.isError &&
    currentGroupCounts.errorCount > groupBaseline.errorCount;

  useEffect(() => {
    if (initializedSeqRef.current !== selectionSeq && groupFreshSuccess && catalogQuery.data) {
      initializedSeqRef.current = selectionSeq;
      setLoaded(catalogQuery.data);
      setDraft(createCatalogDraft(catalogQuery.data));
      setRowErrors({});
      setServerRowErrors({});
      setFormError(null);
    }
  }, [selectionSeq, groupFreshSuccess, catalogQuery.data, groupUpdatedAt]);

  const parentReady =
    needsParents &&
    parentQuery.data !== undefined &&
    !parentQuery.isError &&
    currentParentCounts.dataCount > parentBaseline.dataCount;

  const parentFailed =
    needsParents &&
    parentQuery.isError &&
    currentParentCounts.errorCount > parentBaseline.errorCount;

  const allParentLines = parentReady && parentQuery.data ? parentQuery.data : EMPTY_CATALOG_ITEMS;
  const activeParents = useMemo(
    () => (parentReady && parentQuery.data ? parentQuery.data.filter((line) => line.active) : null),
    [parentReady, parentQuery.data],
  );

  const previewResult = useMemo(() => {
    if (!loaded || !draft) {
      return null;
    }
    return buildCatalogUpsert(activeGroup, loaded, draft, activeParents);
  }, [activeGroup, loaded, draft, activeParents]);

  const isDirty =
    previewResult !== null && (!previewResult.ok || previewResult.input.items.length > 0);
  const isSaving = upsertMutation.isPending;
  const isSavingCurrentSelection = isSaving && savingSelectionSeq === selectionSeq;
  const hasStaleRowError = useMemo(
    () => Object.values(rowErrors).some((err) => err.code === 'stale_row'),
    [rowErrors],
  );

  function resetDraftStateForGroup(nextGroup: CatalogGroup): void {
    initializedSeqRef.current = null;
    const nextSeq = selectionSeqRef.current + 1;
    selectionSeqRef.current = nextSeq;
    activeGroupRef.current = nextGroup;
    setSelectionSeq(nextSeq);
    setGroupBaseline(readCatalogBaseline(queryClient, userId, nextGroup));
    setParentBaseline(
      hasParentGroup(nextGroup)
        ? readCatalogBaseline(queryClient, userId, 'EQUIPMENT_LINE')
        : { dataCount: 0, errorCount: 0 },
    );
    setLoaded(null);
    setDraft(null);
    setRowErrors({});
    setServerRowErrors({});
    setFormError(null);
    setSaveError(null);
    setSaveSucceeded(false);
  }

  function handleGroupChange(nextValue: string | null): void {
    if (!nextValue || nextValue === activeGroup || !Object.hasOwn(CATALOG_GROUPS, nextValue)) {
      return;
    }
    const nextGroup = nextValue as CatalogGroup;
    setActiveGroup(nextGroup);
    resetDraftStateForGroup(nextGroup);
  }

  function handleReloadGroup(): void {
    resetDraftStateForGroup(activeGroup);
    void catalogQuery.refetch();
    if (needsParents) {
      void parentQuery.refetch();
    }
  }

  function clearRowFieldError(rowKey: string, field: CatalogFieldName): void {
    setRowErrors((prev) => {
      const current = prev[rowKey];
      if (!current?.[field]) {
        return prev;
      }
      const nextRow = { ...current };
      delete nextRow[field];
      const next = { ...prev };
      if (Object.keys(nextRow).length === 0) {
        delete next[rowKey];
      } else {
        next[rowKey] = nextRow;
      }
      return next;
    });
    setServerRowErrors((prev) => {
      const current = prev[rowKey];
      if (current?.[field] === undefined) {
        return prev;
      }
      const nextRow = { ...current };
      delete nextRow[field];
      const next = { ...prev };
      if (Object.keys(nextRow).length === 0) {
        delete next[rowKey];
      } else {
        next[rowKey] = nextRow;
      }
      return next;
    });
  }

  function updateDraftRow(
    rowKey: string,
    patch: Partial<CatalogDraftRow>,
    clearedField?: CatalogFieldName,
  ): void {
    setDraft((prev) =>
      prev ? prev.map((row) => (row.key === rowKey ? { ...row, ...patch } : row)) : prev,
    );
    setSaveSucceeded(false);
    setSaveError(null);
    setFormError(null);
    if (clearedField) {
      clearRowFieldError(rowKey, clearedField);
    }
  }

  function handleAddRow(): void {
    if (!extensible || !draft || isSaving) {
      return;
    }
    const nextKey = `new:${nextNewRowSeqRef.current}`;
    nextNewRowSeqRef.current += 1;
    setDraft([
      ...draft,
      {
        key: nextKey,
        isNew: true,
        code: '',
        parent_code: null,
        label_vi: '',
        label_en: '',
        sort: '0',
        active: true,
      },
    ]);
    setSaveSucceeded(false);
    setSaveError(null);
    setFormError(null);
  }

  function handleRemoveNewRow(rowKey: string): void {
    if (!draft || isSavingCurrentSelection) {
      return;
    }
    setDraft(draft.filter((row) => row.key !== rowKey));
    setRowErrors((prev) => {
      if (!(rowKey in prev)) {
        return prev;
      }
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
    setServerRowErrors((prev) => {
      if (!(rowKey in prev)) {
        return prev;
      }
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
    setFormError(null);
    setSaveError(null);
  }

  function translateFieldError(code: CatalogFieldError | undefined): string | undefined {
    if (!code) {
      return undefined;
    }
    return t(`settings:catalog.errors.${code}`);
  }

  function getFieldError(rowKey: string, field: CatalogFieldName): string | undefined {
    const serverErr = serverRowErrors[rowKey]?.[field];
    if (serverErr !== undefined) {
      return translateApiError(t, serverErr);
    }
    return translateFieldError(rowErrors[rowKey]?.[field]);
  }

  function mapServerErrorToRows(
    error: unknown,
    submittedRows: readonly CatalogDraftRow[],
  ): { mapped: ServerRowErrors; showTopBanner: boolean } {
    if (!(error instanceof ApiRequestError)) {
      return { mapped: {}, showTopBanner: true };
    }
    if (error.status === 409 && error.code === 'CONFLICT') {
      const targetRows = submittedRows.filter((row) => row.isNew);
      const targets = targetRows.length > 0 ? targetRows : submittedRows;
      const mapped: ServerRowErrors = {};
      for (const row of targets) {
        mapped[row.key] = { code: error };
      }
      return { mapped, showTopBanner: targets.length === 0 };
    }
    if (error.code === 'CATALOG_PARENT_INVALID') {
      const targetRows = submittedRows.filter((row) => row.parent_code !== null);
      const targets = targetRows.length > 0 ? targetRows : submittedRows;
      const mapped: ServerRowErrors = {};
      for (const row of targets) {
        mapped[row.key] = { parent_code: error };
      }
      return { mapped, showTopBanner: targets.length === 0 };
    }
    return { mapped: {}, showTopBanner: true };
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const expectedScope = getScopeGeneration();
    if (!loaded || !draft || submittingRef.current || upsertMutation.isPending) {
      return;
    }

    const liveGroupState = queryClient.getQueryState<CatalogItemDto[], Error>([
      'org',
      'listCatalog',
      userId,
      activeGroup,
      ADMIN_CATALOG_QUERY,
    ]);
    if (
      !liveGroupState ||
      liveGroupState.status !== 'success' ||
      liveGroupState.data === undefined ||
      liveGroupState.dataUpdateCount <= groupBaseline.dataCount
    ) {
      return;
    }

    let liveActiveParents: CatalogItemDto[] | null = null;
    if (needsParents) {
      const liveParentState = queryClient.getQueryState<CatalogItemDto[], Error>([
        'org',
        'listCatalog',
        userId,
        'EQUIPMENT_LINE',
        ADMIN_CATALOG_QUERY,
      ]);
      if (
        liveParentState &&
        liveParentState.status === 'success' &&
        liveParentState.data !== undefined &&
        liveParentState.dataUpdateCount > parentBaseline.dataCount
      ) {
        liveActiveParents = liveParentState.data.filter((line) => line.active);
      }
    }

    const upsertResult = buildCatalogUpsert(activeGroup, loaded, draft, liveActiveParents);
    if (!upsertResult.ok) {
      setRowErrors(upsertResult.rowErrors);
      setServerRowErrors({});
      setFormError(upsertResult.formError);
      setSaveError(null);
      setSaveSucceeded(false);
      return;
    }

    if (upsertResult.input.items.length === 0) {
      return;
    }

    const submittedGroup = activeGroup;
    const submittedSelectionSeq = selectionSeqRef.current;
    const submittedCodeSet = new Set(upsertResult.input.items.map((item) => item.code));
    const submittedRows = draft.filter((row) => submittedCodeSet.has(row.code.trim()));

    submittingRef.current = true;
    setSavingSelectionSeq(submittedSelectionSeq);
    setRowErrors({});
    setServerRowErrors({});
    setFormError(null);
    setSaveError(null);
    setSaveSucceeded(false);

    upsertMutation.mutate(
      { group: submittedGroup, input: upsertResult.input, expectedScope },
      {
        onSuccess: (writeResult) => {
          const sameSelection =
            selectionSeqRef.current === submittedSelectionSeq &&
            activeGroupRef.current === submittedGroup;
          if (!mountedRef.current || writeResult.status !== 'succeeded' || !sameSelection) {
            return;
          }
          setLoaded(writeResult.data);
          setDraft(createCatalogDraft(writeResult.data));
          setRowErrors({});
          setServerRowErrors({});
          setFormError(null);
          setSaveError(null);
          setSaveSucceeded(true);
        },
        onError: (error) => {
          const sameSelection =
            selectionSeqRef.current === submittedSelectionSeq &&
            activeGroupRef.current === submittedGroup;
          if (!mountedRef.current || !sameSelection) {
            return;
          }
          const { mapped, showTopBanner } = mapServerErrorToRows(error, submittedRows);
          setServerRowErrors(mapped);
          setSaveError(showTopBanner ? error : null);
        },
        onSettled: () => {
          submittingRef.current = false;
          if (mountedRef.current) {
            setSavingSelectionSeq(null);
          }
        },
      },
    );
  }

  function renderParentCell(row: CatalogDraftRow, mobile: boolean) {
    const parentError = getFieldError(row.key, 'parent_code');
    const options = catalogParentOptions(allParentLines, row.parent_code);
    const useEn = i18n.language.startsWith('en');
    const selectData = options.map((opt) => {
      const localized = useEn ? opt.label_en : opt.label_vi;
      return {
        value: opt.value,
        label: opt.inactive
          ? t('settings:catalog.parentInactiveOption', { label: localized, code: opt.value })
          : t('settings:catalog.parentActiveOption', { label: localized, code: opt.value }),
        disabled: opt.disabled,
      };
    });
    const inactiveCurrent = options.find((opt) => opt.inactive && opt.value === row.parent_code);
    const inactiveNoticeText = inactiveCurrent
      ? t('settings:catalog.parentInactiveNotice', {
          label: useEn ? inactiveCurrent.label_en : inactiveCurrent.label_vi,
          code: inactiveCurrent.value,
        })
      : null;

    return (
      <div data-catalog-field="parent_code" style={{ minWidth: 0 }}>
        <Group align="flex-start" wrap="nowrap" gap="xs">
          <Select
            label={mobile ? t('settings:catalog.columns.parent_code') : undefined}
            aria-label={t('settings:catalog.columns.parent_code')}
            placeholder={t('settings:catalog.parentPlaceholder')}
            data={selectData}
            value={row.parent_code}
            disabled={isSavingCurrentSelection}
            error={parentError}
            allowDeselect={false}
            classNames={{ input: 'vpm-touch-input' }}
            style={{ flex: 1, minWidth: mobile ? 0 : 140 }}
            styles={{
              input: { fontSize: '16px', minHeight: '48px' },
            }}
            onChange={(val) => {
              updateDraftRow(row.key, { parent_code: val }, 'parent_code');
            }}
          />
          {row.parent_code !== null && (
            <ActionIcon
              type="button"
              variant="default"
              className="vpm-touch-control"
              size={mobile ? 48 : 40}
              mt={mobile ? 24 : 4}
              disabled={isSavingCurrentSelection}
              aria-label={t('settings:catalog.clearParent')}
              data-catalog-clear-parent={row.key}
              onClick={() => updateDraftRow(row.key, { parent_code: null }, 'parent_code')}
            >
              <IconX size={18} aria-hidden="true" />
            </ActionIcon>
          )}
        </Group>
        {inactiveNoticeText && (
          <Text
            size="xs"
            c="orange.8"
            fw={500}
            mt={4}
            data-catalog-inactive-parent={row.key}
            style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', lineHeight: 1.4 }}
          >
            {inactiveNoticeText}
          </Text>
        )}
      </div>
    );
  }

  function renderCodeCell(row: CatalogDraftRow, mobile: boolean) {
    const codeError = getFieldError(row.key, 'code');
    if (row.isNew) {
      return (
        <div data-catalog-field="code" style={{ minWidth: 0 }}>
          <TextInput
            label={mobile ? t('settings:catalog.columns.code') : undefined}
            aria-label={t('settings:catalog.columns.code')}
            placeholder={t('settings:catalog.placeholders.code')}
            value={row.code}
            disabled={isSavingCurrentSelection}
            error={codeError}
            classNames={{ input: 'vpm-touch-input' }}
            styles={{
              input: {
                fontSize: '16px',
                minHeight: '48px',
                fontFamily: tokens.typography['code-sm'].fontFamily,
              },
            }}
            onChange={(event) =>
              updateDraftRow(row.key, { code: event.currentTarget.value }, 'code')
            }
          />
        </div>
      );
    }

    return (
      <div data-catalog-field="code" style={{ minWidth: 0 }}>
        {mobile && (
          <Text size="xs" fw={600} c={tokens.colors.muted} mb={4}>
            {t('settings:catalog.columns.code')}
          </Text>
        )}
        <Text
          size="sm"
          fw={600}
          style={{
            fontFamily: tokens.typography['code-sm'].fontFamily,
            overflowWrap: 'anywhere',
          }}
        >
          {row.code}
        </Text>
        {codeError && (
          <Text size="xs" c="red" role="alert" mt={4} data-catalog-code-error={row.key}>
            {codeError}
          </Text>
        )}
      </div>
    );
  }

  function renderActiveCell(row: CatalogDraftRow) {
    return (
      <div data-catalog-field="active">
        <Checkbox
          label={
            row.active ? t('settings:catalog.activeLabel') : t('settings:catalog.inactiveLabel')
          }
          checked={row.active}
          disabled={isSavingCurrentSelection}
          onChange={(event) => updateDraftRow(row.key, { active: event.currentTarget.checked })}
          styles={{
            root: {
              minHeight: tokens.spacing['touch-target'],
              display: 'flex',
              alignItems: 'center',
            },
            body: {
              width: '100%',
              alignItems: 'center',
            },
            labelWrapper: {
              flex: 1,
            },
            label: {
              display: 'flex',
              alignItems: 'center',
              minHeight: tokens.spacing['touch-target'],
              width: '100%',
              whiteSpace: 'nowrap',
            },
          }}
        />
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      <Stack gap="md" pb="xl">
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <Title order={2}>{t('settings:catalog.title')}</Title>
          <Group gap="sm" wrap="wrap">
            <ListPreferences
              state={prefs}
              options={columnOptions}
              filters={EMPTY_FILTERS}
              onReset={() => undefined}
            />
            {extensible && (
              <Button
                type="button"
                variant="default"
                leftSection={<IconPlus size={16} aria-hidden="true" />}
                className="vpm-touch-control"
                data-testid="catalog-add-row"
                disabled={!loaded || !draft || isSaving}
                onClick={handleAddRow}
              >
                {t('settings:catalog.addRow')}
              </Button>
            )}
            <Button
              type="submit"
              className="vpm-touch-control"
              data-testid="catalog-save-button"
              loading={isSaving}
              disabled={!loaded || !draft || !isDirty || isSaving}
            >
              {isSaving ? t('settings:catalog.saving') : t('settings:catalog.save')}
            </Button>
          </Group>
        </Group>

        <Card
          withBorder
          radius="md"
          padding="md"
          style={{
            backgroundColor: tokens.colors.surface,
            borderColor: tokens.colors.border,
          }}
        >
          <Group justify="space-between" align="flex-end" wrap="wrap" gap="sm">
            <Select
              label={t('settings:catalog.groupLabel')}
              data={groupOptions}
              value={activeGroup}
              allowDeselect={false}
              data-testid="catalog-group-select"
              classNames={{ input: 'vpm-touch-input' }}
              style={{ flex: '1 1 260px', maxWidth: 420 }}
              styles={{
                input: { fontSize: '16px', minHeight: '48px' },
              }}
              onChange={handleGroupChange}
            />
            <Badge
              variant="light"
              radius="xl"
              size="lg"
              color={extensible ? 'blue' : 'gray'}
              style={{ textTransform: 'none' }}
            >
              {extensible
                ? t('settings:catalog.extensibleBadge')
                : t('settings:catalog.fixedBadge')}
            </Badge>
          </Group>
        </Card>

        {saveSucceeded && (
          <Alert
            role="status"
            color="green"
            radius="md"
            icon={<IconCheck size={18} stroke={2} aria-hidden="true" />}
          >
            {t('settings:catalog.saved')}
          </Alert>
        )}

        {saveSucceeded && catalogQuery.isError && (
          <Alert role="alert" color="yellow" radius="md" data-testid="catalog-reload-error">
            <Group justify="space-between" align="center" wrap="wrap" gap="sm">
              <Text size="sm">{t('settings:catalog.reloadFailed')}</Text>
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                onClick={() => void catalogQuery.refetch()}
              >
                {t('common:retry')}
              </Button>
            </Group>
          </Alert>
        )}

        {parentFailed && (
          <Alert role="alert" color="yellow" radius="md" data-testid="catalog-parent-error">
            <Group justify="space-between" align="center" wrap="wrap" gap="sm">
              <Text size="sm">{t('settings:catalog.parentLoadError')}</Text>
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                onClick={() => void parentQuery.refetch()}
              >
                {t('common:retry')}
              </Button>
            </Group>
          </Alert>
        )}

        {formError === 'too_many' && (
          <Alert role="alert" color="red" radius="md" data-testid="catalog-form-error">
            {t('settings:catalog.errors.too_many', { max: CATALOG_MAX_ITEMS })}
          </Alert>
        )}

        {hasStaleRowError && (
          <Alert role="alert" color="red" radius="md" data-testid="catalog-stale-row-alert">
            <Group justify="space-between" align="center" wrap="wrap" gap="sm">
              <Text size="sm">{t('settings:catalog.errors.stale_row')}</Text>
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                onClick={handleReloadGroup}
              >
                {t('common:retry')}
              </Button>
            </Group>
          </Alert>
        )}

        {saveError !== null && (
          <Alert role="alert" color="red" radius="md" data-testid="catalog-save-error">
            {translateApiError(t, saveError)}
          </Alert>
        )}

        {!loaded && groupFreshError ? (
          <ErrorState error={catalogQuery.error} onRetry={() => void catalogQuery.refetch()} />
        ) : !loaded || !draft ? (
          <LoadingState rows={6} />
        ) : draft.length === 0 ? (
          <EmptyState message={t('settings:catalog.empty')} />
        ) : isDesktop ? (
          <Card
            withBorder
            radius="md"
            padding="md"
            style={{
              backgroundColor: tokens.colors.surface,
              borderColor: tokens.colors.border,
            }}
          >
            <Table.ScrollContainer
              minWidth={0}
              maxHeight={`calc(100dvh - ${tokens.components.header.height} - 16rem)`}
              type="native"
              data-testid="catalog-table-desktop"
            >
              <Table
                stickyHeader
                stickyHeaderOffset={0}
                verticalSpacing="xs"
                horizontalSpacing="xs"
              >
                <Table.Thead
                  style={{
                    backgroundColor: tokens.components['table-header'].backgroundColor,
                    zIndex: 2,
                  }}
                >
                  <Table.Tr>
                    {visibleColumns.map((col) => (
                      <Table.Th
                        key={col}
                        data-catalog-col={col}
                        style={{
                          color: tokens.components['table-header'].textColor,
                          backgroundColor: tokens.components['table-header'].backgroundColor,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {t(`settings:catalog.columns.${col}`)}
                      </Table.Th>
                    ))}
                    {extensible && (
                      <Table.Th
                        style={{
                          color: tokens.components['table-header'].textColor,
                          backgroundColor: tokens.components['table-header'].backgroundColor,
                          width: 44,
                        }}
                      >
                        {t('settings:catalog.columns.actions')}
                      </Table.Th>
                    )}
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {draft.map((row) => (
                    <Table.Tr
                      key={row.key}
                      data-catalog-row={row.key}
                      data-catalog-id={catalogItemIdFromKey(row.key)}
                      data-catalog-code={row.code}
                    >
                      {visibleColumns.map((col) => {
                        switch (col) {
                          case 'code':
                            return (
                              <Table.Td key={col} data-catalog-col={col} style={{ minWidth: 108 }}>
                                {renderCodeCell(row, false)}
                              </Table.Td>
                            );
                          case 'parent_code':
                            return (
                              <Table.Td key={col} data-catalog-col={col} style={{ minWidth: 205 }}>
                                {renderParentCell(row, false)}
                              </Table.Td>
                            );
                          case 'label_vi':
                            return (
                              <Table.Td key={col} data-catalog-col={col} style={{ minWidth: 136 }}>
                                <div data-catalog-field="label_vi">
                                  <TextInput
                                    aria-label={t('settings:catalog.columns.label_vi')}
                                    placeholder={t('settings:catalog.placeholders.label_vi')}
                                    value={row.label_vi}
                                    disabled={isSavingCurrentSelection}
                                    error={getFieldError(row.key, 'label_vi')}
                                    styles={{ input: { fontSize: '16px', minHeight: '48px' } }}
                                    onChange={(event) =>
                                      updateDraftRow(
                                        row.key,
                                        { label_vi: event.currentTarget.value },
                                        'label_vi',
                                      )
                                    }
                                  />
                                </div>
                              </Table.Td>
                            );
                          case 'label_en':
                            return (
                              <Table.Td key={col} data-catalog-col={col} style={{ minWidth: 136 }}>
                                <div data-catalog-field="label_en">
                                  <TextInput
                                    aria-label={t('settings:catalog.columns.label_en')}
                                    placeholder={t('settings:catalog.placeholders.label_en')}
                                    value={row.label_en}
                                    disabled={isSavingCurrentSelection}
                                    error={getFieldError(row.key, 'label_en')}
                                    styles={{ input: { fontSize: '16px', minHeight: '48px' } }}
                                    onChange={(event) =>
                                      updateDraftRow(
                                        row.key,
                                        { label_en: event.currentTarget.value },
                                        'label_en',
                                      )
                                    }
                                  />
                                </div>
                              </Table.Td>
                            );
                          case 'sort':
                            return (
                              <Table.Td key={col} data-catalog-col={col} style={{ width: 76 }}>
                                <div data-catalog-field="sort">
                                  <TextInput
                                    aria-label={t('settings:catalog.columns.sort')}
                                    placeholder={t('settings:catalog.placeholders.sort')}
                                    inputMode="numeric"
                                    value={row.sort}
                                    disabled={isSavingCurrentSelection}
                                    error={getFieldError(row.key, 'sort')}
                                    styles={{ input: { fontSize: '16px', minHeight: '48px' } }}
                                    onChange={(event) =>
                                      updateDraftRow(
                                        row.key,
                                        { sort: event.currentTarget.value },
                                        'sort',
                                      )
                                    }
                                  />
                                </div>
                              </Table.Td>
                            );
                          case 'active':
                            return (
                              <Table.Td key={col} data-catalog-col={col} style={{ minWidth: 112 }}>
                                {renderActiveCell(row)}
                              </Table.Td>
                            );
                        }
                      })}
                      {extensible && (
                        <Table.Td>
                          {row.isNew ? (
                            <ActionIcon
                              type="button"
                              variant="subtle"
                              color="red"
                              className="vpm-touch-control"
                              size={40}
                              disabled={isSavingCurrentSelection}
                              aria-label={t('settings:catalog.removeNewRow')}
                              data-catalog-remove-row={row.key}
                              onClick={() => handleRemoveNewRow(row.key)}
                            >
                              <IconTrash size={18} aria-hidden="true" />
                            </ActionIcon>
                          ) : null}
                        </Table.Td>
                      )}
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          </Card>
        ) : (
          <Stack gap="sm" data-testid="catalog-cards-mobile">
            {draft.map((row) => (
              <Card
                key={row.key}
                withBorder
                radius="md"
                padding="md"
                data-catalog-row={row.key}
                data-catalog-id={catalogItemIdFromKey(row.key)}
                data-catalog-code={row.code}
                style={{
                  backgroundColor: tokens.colors.surface,
                  borderColor: tokens.colors.border,
                  minWidth: 0,
                }}
              >
                <Stack gap="sm">
                  {visibleColumns.includes('code') && (
                    <div data-catalog-col="code">{renderCodeCell(row, true)}</div>
                  )}

                  {visibleColumns.includes('parent_code') && (
                    <div data-catalog-col="parent_code">{renderParentCell(row, true)}</div>
                  )}

                  {visibleColumns.includes('label_vi') && (
                    <div data-catalog-col="label_vi" data-catalog-field="label_vi">
                      <TextInput
                        label={t('settings:catalog.columns.label_vi')}
                        placeholder={t('settings:catalog.placeholders.label_vi')}
                        value={row.label_vi}
                        disabled={isSavingCurrentSelection}
                        error={getFieldError(row.key, 'label_vi')}
                        classNames={{ input: 'vpm-touch-input' }}
                        styles={{ input: { fontSize: '16px', minHeight: '48px' } }}
                        onChange={(event) =>
                          updateDraftRow(
                            row.key,
                            { label_vi: event.currentTarget.value },
                            'label_vi',
                          )
                        }
                      />
                    </div>
                  )}

                  {visibleColumns.includes('label_en') && (
                    <div data-catalog-col="label_en" data-catalog-field="label_en">
                      <TextInput
                        label={t('settings:catalog.columns.label_en')}
                        placeholder={t('settings:catalog.placeholders.label_en')}
                        value={row.label_en}
                        disabled={isSavingCurrentSelection}
                        error={getFieldError(row.key, 'label_en')}
                        classNames={{ input: 'vpm-touch-input' }}
                        styles={{ input: { fontSize: '16px', minHeight: '48px' } }}
                        onChange={(event) =>
                          updateDraftRow(
                            row.key,
                            { label_en: event.currentTarget.value },
                            'label_en',
                          )
                        }
                      />
                    </div>
                  )}

                  {visibleColumns.includes('sort') && (
                    <div data-catalog-col="sort" data-catalog-field="sort">
                      <TextInput
                        label={t('settings:catalog.columns.sort')}
                        placeholder={t('settings:catalog.placeholders.sort')}
                        inputMode="numeric"
                        value={row.sort}
                        disabled={isSavingCurrentSelection}
                        error={getFieldError(row.key, 'sort')}
                        classNames={{ input: 'vpm-touch-input' }}
                        styles={{ input: { fontSize: '16px', minHeight: '48px' } }}
                        onChange={(event) =>
                          updateDraftRow(row.key, { sort: event.currentTarget.value }, 'sort')
                        }
                      />
                    </div>
                  )}

                  {visibleColumns.includes('active') && (
                    <div data-catalog-col="active">{renderActiveCell(row)}</div>
                  )}

                  {row.isNew && (
                    <Button
                      type="button"
                      variant="subtle"
                      color="red"
                      leftSection={<IconTrash size={16} aria-hidden="true" />}
                      className="vpm-touch-control"
                      data-catalog-remove-row={row.key}
                      disabled={isSavingCurrentSelection}
                      onClick={() => handleRemoveNewRow(row.key)}
                    >
                      {t('settings:catalog.removeNewRow')}
                    </Button>
                  )}
                </Stack>
              </Card>
            ))}
          </Stack>
        )}
      </Stack>
    </form>
  );
}
