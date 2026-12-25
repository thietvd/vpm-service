import {
  Badge,
  Card,
  Divider,
  Group,
  Pagination,
  SimpleGrid,
  Stack,
  Table,
  Text,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import type { AuditLogDto, Page } from '@vpm/shared';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { tokens } from '../theme/tokens.gen';
import { EmptyState } from './EmptyState';
import { MobileField } from './MobileField';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

function formatAuditDateTime(iso: string | null | undefined, fallback: string): string {
  if (!iso) {
    return fallback;
  }
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  const shifted = new Date(ms + VN_OFFSET_MS);
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = String(shifted.getUTCFullYear()).padStart(4, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const min = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}

export const AUDIT_COLUMNS = [
  'at',
  'user_id',
  'source',
  'entity',
  'entity_id',
  'field',
  'old_value',
  'new_value',
] as const;

export type AuditColumn = (typeof AUDIT_COLUMNS)[number];

const AUDIT_COLUMN_SET: ReadonlySet<string> = new Set(AUDIT_COLUMNS);

export interface AuditTableProps {
  data: Page<AuditLogDto>;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  columns: readonly string[];
  onClear?: () => void;
}

export function AuditTable({
  data,
  page,
  pageSize,
  onPageChange,
  columns,
  onClear,
}: AuditTableProps) {
  const { t } = useTranslation(['audit', 'ticket']);
  const isDesktop = useMediaQuery('(min-width: 48em)', false, {
    getInitialValueInEffect: false,
  });

  const visibleColumns = useMemo<AuditColumn[]>(() => {
    const filtered = columns.filter((col): col is AuditColumn => AUDIT_COLUMN_SET.has(col));
    return filtered.length > 0 ? filtered : [...AUDIT_COLUMNS];
  }, [columns]);

  const dash = t('ticket:emptyValue');
  const safePageSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(data.total / safePageSize));
  const currentPage = Math.min(Math.max(1, page), totalPages);

  const formatCellValue = (row: AuditLogDto, col: AuditColumn): string => {
    switch (col) {
      case 'at':
        return formatAuditDateTime(row.at, dash);
      case 'user_id':
        return row.user_id === null ? dash : t('audit:actorId', { id: row.user_id });
      case 'source':
        return t(`audit:sources.${row.source}`, { defaultValue: row.source });
      case 'entity':
        return t(`audit:entities.${row.entity}`, { defaultValue: row.entity });
      case 'entity_id':
        return row.entity_id;
      case 'field':
        return row.field === null ? dash : row.field;
      case 'old_value':
        return row.old_value === null ? dash : row.old_value;
      case 'new_value':
        return row.new_value === null ? dash : row.new_value;
    }
  };

  const isNullColumnValue = (row: AuditLogDto, col: AuditColumn): boolean => {
    switch (col) {
      case 'user_id':
        return row.user_id === null;
      case 'field':
        return row.field === null;
      case 'old_value':
        return row.old_value === null;
      case 'new_value':
        return row.new_value === null;
      default:
        return false;
    }
  };

  const renderDesktopCell = (row: AuditLogDto, col: AuditColumn) => {
    const value = formatCellValue(row, col);
    const muted = isNullColumnValue(row, col);

    if (col === 'source') {
      return (
        <Table.Td key={col} data-audit-col={col} style={{ whiteSpace: 'nowrap' }}>
          <Badge
            variant="light"
            radius="xl"
            styles={{
              root: {
                backgroundColor: tokens.colors['info-soft'],
                color: tokens.colors.info,
                textTransform: 'none',
              },
            }}
          >
            {value}
          </Badge>
        </Table.Td>
      );
    }

    const isTabular = col === 'at' || col === 'user_id';
    const isMono = col === 'entity_id' || col === 'field';
    const isValueCol = col === 'old_value' || col === 'new_value';

    return (
      <Table.Td
        key={col}
        data-audit-col={col}
        style={{
          whiteSpace: col === 'at' || col === 'user_id' ? 'nowrap' : undefined,
          fontFeatureSettings: isTabular ? tokens.typography['data-md'].fontFeature : undefined,
          fontFamily: isMono ? tokens.typography['code-sm'].fontFamily : undefined,
          color: muted ? tokens.colors.muted : tokens.colors.text,
          maxWidth: isValueCol ? 280 : undefined,
          overflowWrap: 'anywhere',
        }}
      >
        {value}
      </Table.Td>
    );
  };

  return (
    <Stack gap="md">
      <Group justify="flex-end">
        <Text
          size="sm"
          fw={tokens.typography['label-md'].fontWeight}
          c={tokens.colors.muted}
          data-testid="audit-table-total"
          style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
        >
          {t('audit:total', { total: data.total })}
        </Text>
      </Group>

      {data.items.length === 0 ? (
        <EmptyState message={t('audit:empty')} onClear={onClear} />
      ) : isDesktop ? (
        <Card
          style={{
            backgroundColor: tokens.colors.surface,
            borderColor: tokens.colors.border,
          }}
        >
          <Stack gap="md">
            <Table.ScrollContainer
              minWidth={720}
              maxHeight={`calc(100dvh - ${tokens.components.header.height} - 14rem)`}
              type="native"
              data-testid="audit-table-desktop"
            >
              <Table
                stickyHeader
                stickyHeaderOffset={0}
                highlightOnHover
                verticalSpacing="xs"
                horizontalSpacing="sm"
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
                        style={{
                          color: tokens.components['table-header'].textColor,
                          backgroundColor: tokens.components['table-header'].backgroundColor,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {t(`audit:columns.${col}`)}
                      </Table.Th>
                    ))}
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.items.map((row) => (
                    <Table.Tr key={row.id} data-testid="audit-log-row" data-audit-id={row.id}>
                      {visibleColumns.map((col) => renderDesktopCell(row, col))}
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>

            {totalPages > 1 ? (
              <Group justify="flex-end">
                <Pagination
                  total={totalPages}
                  value={currentPage}
                  onChange={onPageChange}
                  classNames={{ control: 'vpm-touch-control' }}
                  getControlProps={(control) => ({
                    'aria-label': t(`audit:pagination.${control}`),
                  })}
                  getItemProps={(p) => ({
                    'aria-label': t('audit:pagination.page', { page: p }),
                  })}
                />
              </Group>
            ) : null}
          </Stack>
        </Card>
      ) : (
        <Stack gap="sm" data-testid="audit-table-mobile">
          {data.items.map((row) => (
            <Card
              key={row.id}
              data-testid="audit-log-card"
              data-audit-id={row.id}
              style={{
                backgroundColor: tokens.colors.surface,
                borderColor: tokens.colors.border,
              }}
            >
              <Stack gap="sm">
                <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
                  <Stack gap={0} style={{ minWidth: 0 }}>
                    {visibleColumns.includes('entity') ? (
                      <Text
                        size="sm"
                        fw={tokens.typography['label-md'].fontWeight}
                        style={{ overflowWrap: 'anywhere' }}
                      >
                        {formatCellValue(row, 'entity')}
                      </Text>
                    ) : null}
                    {visibleColumns.includes('at') ? (
                      <Text
                        size="xs"
                        c={tokens.colors.muted}
                        style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
                      >
                        {formatCellValue(row, 'at')}
                      </Text>
                    ) : null}
                  </Stack>
                  {visibleColumns.includes('source') ? (
                    <Badge
                      variant="light"
                      radius="xl"
                      styles={{
                        root: {
                          backgroundColor: tokens.colors['info-soft'],
                          color: tokens.colors.info,
                          textTransform: 'none',
                        },
                      }}
                    >
                      {formatCellValue(row, 'source')}
                    </Badge>
                  ) : null}
                </Group>

                {visibleColumns.some((c) => c !== 'entity' && c !== 'at' && c !== 'source') ? (
                  <>
                    <Divider color={tokens.colors.border} />
                    <SimpleGrid cols={1} spacing="xs">
                      {visibleColumns
                        .filter((c) => c !== 'entity' && c !== 'at' && c !== 'source')
                        .map((col) => (
                          <MobileField
                            key={col}
                            label={t(`audit:columns.${col}`)}
                            value={formatCellValue(row, col)}
                            mono={col === 'entity_id' || col === 'field'}
                            tabular={col === 'user_id'}
                            muted={isNullColumnValue(row, col)}
                          />
                        ))}
                    </SimpleGrid>
                  </>
                ) : null}
              </Stack>
            </Card>
          ))}

          {totalPages > 1 ? (
            <Group justify="center">
              <Pagination
                total={totalPages}
                value={currentPage}
                onChange={onPageChange}
                siblings={0}
                classNames={{ control: 'vpm-touch-control' }}
                getControlProps={(control) => ({
                  'aria-label': t(`audit:pagination.${control}`),
                })}
                getItemProps={(p) => ({
                  'aria-label': t('audit:pagination.page', { page: p }),
                })}
              />
            </Group>
          ) : null}
        </Stack>
      )}
    </Stack>
  );
}
