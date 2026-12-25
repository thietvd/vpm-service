import { Box, Card, Group, List, Pagination, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import type { ImportKind } from '@vpm/api-client';
import type { ImportErrorItem, ImportResult } from '@vpm/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { translateImportIssue } from '../../i18n/api-error';
import { tokens } from '../../theme/tokens.gen';
import { importColumnLabel } from './import-errors';
import { outcomeOf } from './import-state';

export const ISSUES_PAGE_SIZE = 50;

const WRAP_ANYWHERE = { overflowWrap: 'anywhere' } as const;

interface IssueListProps {
  headingOrder: 2 | 3;
  group: 'errors' | 'warnings';
  kind: ImportKind;
  items: readonly Pick<ImportErrorItem, 'row' | 'column' | 'code'>[];
}

/** Tệp có thể có 20.000 dòng lỗi nên chia trang ở web. Không hiện `message` của máy chủ. */
function IssueList({ headingOrder, group, kind, items }: IssueListProps) {
  const { t } = useTranslation(['excel', 'errors', 'equipment']);
  const isDesktop = useMediaQuery('(min-width: 48em)', false, { getInitialValueInEffect: false });
  const [page, setPage] = useState(1);
  const totalPages = Math.ceil(items.length / ISSUES_PAGE_SIZE);
  const start = (page - 1) * ISSUES_PAGE_SIZE;

  return (
    <Stack gap="sm" data-testid={`import-${group}`}>
      <Title order={headingOrder} size="h3">
        {t(`excel:result.${group}`, { total: items.length })}
      </Title>
      {group === 'warnings' ? (
        <Text size="sm" c={tokens.colors.muted}>
          {t('excel:result.warningsHint')}
        </Text>
      ) : null}
      <List size="sm" spacing="xs" style={WRAP_ANYWHERE}>
        {items.slice(start, start + ISSUES_PAGE_SIZE).map((item, index) => (
          <List.Item key={start + index}>
            {translateImportIssue(t, {
              ...item,
              column: item.column === null ? null : importColumnLabel(t, kind, item.column),
            })}
          </List.Item>
        ))}
      </List>
      {totalPages > 1 ? (
        <Group
          component="nav"
          aria-label={t(`excel:result.${group}Pages`)}
          justify={isDesktop ? 'flex-end' : 'center'}
        >
          <Pagination
            total={totalPages}
            value={page}
            siblings={isDesktop ? 1 : 0}
            classNames={{ control: 'vpm-touch-control' }}
            getControlProps={(control) => ({
              'aria-label': t(`equipment:list.pagination.${control}`),
            })}
            getItemProps={(item) => ({
              'aria-label': t('equipment:list.pagination.page', { page: item }),
            })}
            onChange={setPage}
          />
        </Group>
      ) : null}
    </Stack>
  );
}

export interface ImportResultPanelProps {
  kind: ImportKind;
  result: ImportResult;
  stage: 'check' | 'commit';
}

/** Hiện nguyên số của máy chủ, không tự tính. Màn đặt `key` theo lượt chạy để số trang về 1. */
export function ImportResultPanel({ kind, result, stage }: ImportResultPanelProps) {
  const { t } = useTranslation('excel');
  const outcome = outcomeOf(result);
  // Nhập xong thì đầu khối là lời báo, không phải tiêu đề, nên các mục con lên một bậc.
  const headingOrder = stage === 'check' ? 3 : 2;

  const stats: [string, string, number][] = [
    ['total_rows', t('excel:result.total_rows'), result.total_rows],
    ['valid_rows', t('excel:result.valid_rows'), result.valid_rows],
    ['imported_rows', t('excel:result.imported_rows'), result.imported_rows],
    ['created', t(`excel:result.created.${kind}`), result.created],
  ];
  if (kind === 'equipment') {
    stats.push(['updated', t('excel:result.updated'), result.updated]);
  }

  return (
    <Card
      data-testid="import-result"
      data-stage={stage}
      style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
    >
      <Stack gap="lg">
        {stage === 'check' ? (
          <Stack gap={4} role="status">
            <Title order={2}>{t('excel:result.checkTitle')}</Title>
            <Text size="sm" c={tokens.colors.muted}>
              {t('excel:result.checkNote')}
            </Text>
          </Stack>
        ) : (
          <AdminAlert variant={outcome === 'complete' ? 'success' : 'warning'}>
            {t(`excel:result.${outcome}`)}
          </AdminAlert>
        )}

        <SimpleGrid component="dl" cols={{ base: 2, sm: stats.length }} spacing="md" m={0}>
          {stats.map(([field, label, value]) => (
            <div key={field} data-testid={`import-stat-${field}`}>
              <Text component="dt" size="sm" c={tokens.colors.muted}>
                {label}
              </Text>
              <Text component="dd" m={0} fw={tokens.typography['label-md'].fontWeight}>
                {value}
              </Text>
            </div>
          ))}
        </SimpleGrid>

        {result.branches_created.length > 0 ? (
          <Box data-testid="import-branches">
            <Title order={headingOrder} size="h3" mb="sm">
              {t(`excel:result.${stage === 'check' ? 'branchesPlanned' : 'branchesCreated'}`, {
                total: result.branches_created.length,
              })}
            </Title>
            <List size="sm" spacing="xs" style={WRAP_ANYWHERE}>
              {result.branches_created.map((item, index) => (
                <List.Item key={index}>
                  {t('excel:result.branchItem', {
                    customer: item.customer_name,
                    branch: item.branch_name,
                  })}
                </List.Item>
              ))}
            </List>
          </Box>
        ) : null}

        {result.errors.length > 0 ? (
          <IssueList headingOrder={headingOrder} group="errors" kind={kind} items={result.errors} />
        ) : null}
        {result.warnings.length > 0 ? (
          <IssueList
            headingOrder={headingOrder}
            group="warnings"
            kind={kind}
            items={result.warnings}
          />
        ) : null}
      </Stack>
    </Card>
  );
}
