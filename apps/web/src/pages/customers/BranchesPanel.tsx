import { Button, Card, Group, Stack, Text, Title } from '@mantine/core';
import { IconEdit, IconPlus } from '@tabler/icons-react';
import type { BranchDto } from '@vpm/shared';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ListStates } from '../../components/admin/ListStates';
import {
  ResponsiveRecords,
  type ResponsiveRecordAction,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { ListPreferences } from '../../components/ListPreferences';
import { customersKeys, useBranchMutations, useListBranches } from '../../queries/customers';
import { useListCatalog } from '../../queries/org';
import { useListPreferences } from '../../queries/preferences';
import { useSession } from '../../session/useSession';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { useLatestRecord } from '../users/useLatestRecord';
import { formatUserDateTime } from '../users/user-helpers';
import { BranchFormModal, type BranchFormSubmitPayload } from './BranchFormModal';
import { CU02_COLUMNS } from './customer-columns';
import { useRecordModal } from './useRecordModal';
import { SavedNotice } from './WriteFeedback';

const BRANCH_COLUMNS = ['address', 'type', 'cit_company', 'coordinates', 'updated_at'] as const;
const CATALOG_GROUP = 'BRANCH_TYPE';
const CATALOG_QUERY = { include_inactive: true } as const;
const NO_FILTERS = {} as const;

/** Khối chi nhánh của một khách hàng. Màn cha đặt `key` theo khách hàng để đổi thì dựng lại. */
export function BranchesPanel({ customerId }: { customerId: number }) {
  const { t, i18n } = useTranslation(['customers', 'common']);
  const { can } = useSession();
  const { ready, userId } = useSessionReady({ permission: 'customer.view' });
  const canManage = can('customer.manage');
  const mutations = useBranchMutations(customerId);
  const prefs = useListPreferences({
    screenCode: 'CU-02',
    tableKey: 'branches',
    allowedColumns: CU02_COLUMNS,
    allowedFilters: NO_FILTERS,
  });

  const listKey = customersKeys.listBranches(userId, customerId);
  const denied = useDeniedQuery(listKey);
  const isDenied = denied.deniedError !== null;
  const branchesQuery = useListBranches(customerId, ready && !isDenied);
  const source = toSourceState(branchesQuery, denied);
  const branches = source.data ?? [];

  // Đúng khóa mà useListCatalog dùng.
  const typesDenied = useDeniedQuery(['org', 'listCatalog', userId, CATALOG_GROUP, CATALOG_QUERY]);
  const types = toSourceState(
    useListCatalog(CATALOG_GROUP, CATALOG_QUERY, ready && typesDenied.deniedError === null),
    typesDenied,
  );

  const record = useRecordModal<BranchDto>({
    queryKey: listKey,
    query: branchesQuery,
    isDenied,
    write: mutations,
  });
  const { modal } = record;
  const latest = useLatestRecord<BranchDto[], BranchDto>({
    queryKey: listKey,
    query: branchesQuery,
    pick: (data) =>
      modal?.kind === 'edit' ? data.find((branch) => branch.id === modal.base.id) : undefined,
  });

  const handleSubmit = (payload: BranchFormSubmitPayload) => {
    const targetId = payload.kind === 'edit' ? payload.id : null;
    void record.submit({ openSeq: payload.openSeq, targetId }, (expectedScope) =>
      payload.kind === 'edit'
        ? mutations.update({ branchId: payload.id, input: payload.input, expectedScope })
        : mutations.create({ input: payload.input, expectedScope }),
    );
  };

  const columnOptions = useMemo(
    () => BRANCH_COLUMNS.map((col) => ({ value: col, label: t(`customers:branch.fields.${col}`) })),
    [t],
  );

  const columns = useMemo<ResponsiveRecordColumn<BranchDto>[]>(() => {
    const dash = t('customers:customer.emptyValue');
    const typeLabel = (code: string): string => {
      const item = types.data?.find((candidate) => candidate.code === code);
      return item === undefined ? code : i18n.language === 'en' ? item.label_en : item.label_vi;
    };
    const renderers: Record<
      (typeof BRANCH_COLUMNS)[number],
      ResponsiveRecordColumn<BranchDto>['render']
    > = {
      address: (branch) => branch.address ?? dash,
      type: (branch) => (branch.type === null ? dash : typeLabel(branch.type)),
      cit_company: (branch) => branch.cit_company ?? dash,
      coordinates: ({ latitude, longitude }) =>
        latitude === null && longitude === null
          ? dash
          : t('customers:branch.coordinatesValue', {
              latitude: latitude ?? dash,
              longitude: longitude ?? dash,
            }),
      updated_at: (branch) => formatUserDateTime(branch.updated_at, dash),
    };
    return [
      {
        key: 'name',
        header: t('customers:branch.fields.name'),
        mobile: 'title',
        render: (branch) => branch.name,
      },
      ...BRANCH_COLUMNS.filter((col) => prefs.columns.includes(col)).map(
        (col): ResponsiveRecordColumn<BranchDto> => ({
          key: col,
          header: t(`customers:branch.fields.${col}`),
          mobile: 'meta',
          render: renderers[col],
        }),
      ),
    ];
  }, [t, i18n.language, prefs.columns, types.data]);

  const rowActions: ResponsiveRecordAction<BranchDto>[] = canManage
    ? [
        {
          key: 'edit',
          label: t('customers:branch.actions.edit'),
          ariaLabel: (branch) => t('customers:branch.actions.editBranch', { name: branch.name }),
          icon: <IconEdit size={14} aria-hidden="true" />,
          disabled: () => record.isLocked,
          onClick: (branch) => record.open({ kind: 'edit', base: branch }),
        },
      ]
    : [];

  return (
    <Card
      component="section"
      aria-labelledby="customer-branches-title"
      data-testid="customer-branches"
      style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
    >
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
          <Stack gap={4} style={{ minWidth: 0 }}>
            <Title order={2} size="h3" id="customer-branches-title">
              {t('customers:branch.title')}
            </Title>
            {source.isReady ? (
              <Text size="sm" c={tokens.colors.muted}>
                {t('customers:branch.summaryCount', { count: branches.length })}
              </Text>
            ) : null}
          </Stack>
          <Group wrap="wrap" gap="xs">
            <ListPreferences
              state={prefs}
              options={columnOptions}
              filters={NO_FILTERS}
              onReset={() => undefined}
            />
            {canManage ? (
              <Button
                type="button"
                className="vpm-touch-control"
                disabled={record.isLocked}
                leftSection={<IconPlus size={16} aria-hidden="true" />}
                onClick={() => record.open({ kind: 'create' })}
              >
                {t('customers:branch.actions.create')}
              </Button>
            ) : null}
          </Group>
        </Group>

        <SavedNotice
          name={record.saved?.name ?? null}
          needsReload={record.needsReload}
          onReload={source.retry}
          onDismiss={record.dismissSaved}
        />

        <ListStates
          isLoading={source.isPending}
          error={denied.deniedError ?? branchesQuery.error}
          onRetry={source.retry}
          isEmpty={branches.length === 0}
          emptyMessage={t(`customers:branch.empty.${canManage ? 'none' : 'noneViewOnly'}`)}
        >
          <ResponsiveRecords
            records={branches}
            getKey={(branch) => branch.id}
            getTestId={(branch) => `branch-row-${branch.id}`}
            columns={columns}
            actions={rowActions}
            actionsHeader={t('customers:branch.actionsHeader')}
            minTableWidth={860}
          />
        </ListStates>
      </Stack>

      {/* Ngoài ListStates, để danh sách lỗi không gỡ hộp đang nhập. */}
      {modal !== null ? (
        <BranchFormModal
          key={modal.openSeq}
          target={modal}
          types={types}
          conflict={record.hasConflict ? latest : null}
          isSubmitting={record.isSaving}
          submitError={record.submitError}
          onLatestLoaded={() => record.latestLoaded(modal.openSeq)}
          onClose={() => record.close(modal.openSeq)}
          onSubmit={handleSubmit}
        />
      ) : null}
    </Card>
  );
}
