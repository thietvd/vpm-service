import {
  Anchor,
  Badge,
  Button,
  Card,
  Group,
  Pagination,
  Select,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { EMAIL_STATES, type EmailState } from '@vpm/shared';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { DemoSlot } from '../../demo-bridge';
import { useListEmails } from '../../queries/emails';
import { tokens } from '../../theme/tokens.gen';
import { formatVnDateTime } from '../tickets/format';

const EMAIL_STATE_SET: ReadonlySet<string> = new Set(EMAIL_STATES);
const PAGE_SIZE_OPTIONS = [5, 20, 50, 100, 200] as const;
const DEFAULT_PAGE_SIZE = 50;

function parsePositiveInt(raw: string | null, fallback: number, max?: number): number {
  if (!raw || !/^\d+$/.test(raw.trim())) {
    return fallback;
  }
  const num = Number(raw.trim());
  if (!Number.isSafeInteger(num) || num < 1) {
    return fallback;
  }
  if (max !== undefined && num > max) {
    return fallback;
  }
  return num;
}

function getEmailStateStyle(state: EmailState): { bg: string; color: string } {
  switch (state) {
    case 'DA_TAO_TICKET':
    case 'DA_CAP_NHAT_TICKET':
      return { bg: tokens.colors['success-soft'], color: tokens.colors.success };
    case 'HANG_DOI_TAY':
    case 'CHO_XAC_NHAN':
    case 'TMS_KHONG_KHOP':
      return { bg: tokens.colors['warning-soft'], color: tokens.colors.warning };
    case 'LOI':
      return { bg: tokens.colors['danger-soft'], color: tokens.colors.danger };
    case 'BO_QUA':
    case 'TRUNG':
      return { bg: tokens.colors.background, color: tokens.colors.muted };
    default:
      return { bg: tokens.colors['info-soft'], color: tokens.colors.info };
  }
}

export function EmailListPage() {
  const { t } = useTranslation(['email', 'common', 'ticket']);
  const [searchParams, setSearchParams] = useSearchParams();

  const rawState = searchParams.get('state');
  const stateFilter: EmailState | undefined =
    rawState && EMAIL_STATE_SET.has(rawState) ? (rawState as EmailState) : undefined;
  const page = parsePositiveInt(searchParams.get('page'), 1);
  const pageSize = parsePositiveInt(searchParams.get('page_size'), DEFAULT_PAGE_SIZE, 200);

  const { data, isLoading, isError, error, refetch } = useListEmails({
    state: stateFilter,
    page,
    page_size: pageSize,
  });

  const updateParams = (next: { state?: EmailState; page?: number; pageSize?: number }) => {
    const params = new URLSearchParams();
    if (next.state) {
      params.set('state', next.state);
    }
    if (next.page && next.page > 1) {
      params.set('page', String(next.page));
    }
    if (next.pageSize && next.pageSize !== DEFAULT_PAGE_SIZE) {
      params.set('page_size', String(next.pageSize));
    }
    setSearchParams(params);
  };

  const stateOptions = EMAIL_STATES.map((code) => ({
    value: code,
    label: t(`email:states.${code}`),
  }));

  const pageSizeOptions = PAGE_SIZE_OPTIONS.map((n) => ({
    value: String(n),
    label: t('email:filters.pageSizeOption', { count: n }),
  }));

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const dash = t('ticket:emptyValue');

  useEffect(() => {
    if (!data || page <= totalPages) {
      return;
    }
    const params = new URLSearchParams();
    if (stateFilter) {
      params.set('state', stateFilter);
    }
    if (totalPages > 1) {
      params.set('page', String(totalPages));
    }
    if (pageSize !== DEFAULT_PAGE_SIZE) {
      params.set('page_size', String(pageSize));
    }
    setSearchParams(params, { replace: true });
  }, [data, page, totalPages, stateFilter, pageSize, setSearchParams]);

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="md">
        <Stack gap={0}>
          <Group gap="sm" align="center" wrap="wrap">
            <Title order={1}>{t('email:title')}</Title>
            {data ? (
              <Badge
                variant="light"
                data-testid="email-list-total"
                styles={{
                  root: {
                    backgroundColor: tokens.colors['primary-soft'],
                    color: tokens.colors['primary-strong'],
                    textTransform: 'none',
                  },
                }}
              >
                {t('email:total', { total: data.total })}
              </Badge>
            ) : null}
          </Group>
          <Text size="sm" c={tokens.colors.muted}>
            {t('email:subtitle')}
          </Text>
        </Stack>

        <DemoSlot name="email-simulate" />
      </Group>

      <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
        <Group align="flex-end" gap="md" wrap="wrap">
          <Select
            label={t('email:filters.stateLabel')}
            placeholder={t('email:filters.statePlaceholder')}
            data={stateOptions}
            value={stateFilter ?? null}
            clearable
            w={260}
            onChange={(val) => {
              updateParams({
                state: val && EMAIL_STATE_SET.has(val) ? val : undefined,
                page: 1,
                pageSize,
              });
            }}
          />

          {stateFilter ? (
            <Button
              variant="default"
              className="vpm-touch-control"
              onClick={() => {
                updateParams({ state: undefined, page: 1, pageSize });
              }}
            >
              {t('common:clearFilters')}
            </Button>
          ) : null}
        </Group>
      </Card>

      {isLoading ? (
        <LoadingState rows={6} />
      ) : isError ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          message={stateFilter ? t('email:emptyFiltered') : t('email:empty')}
          onClear={
            stateFilter
              ? () => {
                  updateParams({ state: undefined, page: 1, pageSize });
                }
              : undefined
          }
        />
      ) : (
        <Card
          p={0}
          style={{
            backgroundColor: tokens.colors.surface,
            borderColor: tokens.colors.border,
            overflow: 'hidden',
          }}
        >
          <Table.ScrollContainer minWidth={860}>
            <Table highlightOnHover verticalSpacing="sm" horizontalSpacing="md">
              <Table.Thead
                style={{ backgroundColor: tokens.components['table-header'].backgroundColor }}
              >
                <Table.Tr>
                  <Table.Th
                    style={{
                      color: tokens.components['table-header'].textColor,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {t('email:columns.receivedAt')}
                  </Table.Th>
                  <Table.Th
                    style={{
                      color: tokens.components['table-header'].textColor,
                      minWidth: '12rem',
                    }}
                  >
                    {t('email:columns.sender')}
                  </Table.Th>
                  <Table.Th
                    style={{
                      color: tokens.components['table-header'].textColor,
                      minWidth: '22rem',
                    }}
                  >
                    {t('email:columns.subject')}
                  </Table.Th>
                  <Table.Th
                    style={{
                      color: tokens.components['table-header'].textColor,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {t('email:columns.state')}
                  </Table.Th>
                  <Table.Th
                    style={{
                      color: tokens.components['table-header'].textColor,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {t('email:columns.ticket')}
                  </Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {data.items.map((item) => {
                  const st = getEmailStateStyle(item.state);
                  return (
                    <Table.Tr key={item.id} data-testid="email-row">
                      <Table.Td
                        style={{
                          whiteSpace: 'nowrap',
                          fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                        }}
                      >
                        {formatVnDateTime(item.received_at, dash)}
                      </Table.Td>
                      <Table.Td style={{ minWidth: '12rem' }}>
                        <Text
                          size="sm"
                          style={{
                            fontFamily: tokens.typography['code-sm'].fontFamily,
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {item.sender}
                        </Text>
                      </Table.Td>
                      <Table.Td style={{ minWidth: '22rem' }}>
                        <Text size="sm" style={{ lineHeight: 1.45 }}>
                          {item.subject}
                        </Text>
                      </Table.Td>
                      <Table.Td style={{ whiteSpace: 'nowrap', width: '1%' }}>
                        <Badge
                          variant="filled"
                          radius="xl"
                          styles={{
                            root: {
                              backgroundColor: st.bg,
                              color: st.color,
                              textTransform: 'none',
                              width: 'max-content',
                              maxWidth: 'none',
                              overflow: 'visible',
                            },
                          }}
                        >
                          {t(`email:states.${item.state}`)}
                        </Badge>
                      </Table.Td>
                      <Table.Td
                        style={{
                          whiteSpace: 'nowrap',
                          fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                        }}
                      >
                        {item.ticket_id && item.ticket_no ? (
                          <Anchor
                            component={Link}
                            to={`/ticket/${item.ticket_id}`}
                            fw={tokens.typography['label-md'].fontWeight}
                          >
                            {item.ticket_no}
                          </Anchor>
                        ) : (
                          <Text size="sm" c={tokens.colors.muted}>
                            {dash}
                          </Text>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>

          <Group
            justify="space-between"
            align="center"
            p="md"
            wrap="wrap"
            gap="sm"
            style={{
              borderTop: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
            }}
          >
            <Select
              aria-label={t('email:filters.pageSizeLabel')}
              data={pageSizeOptions}
              value={String(pageSize)}
              allowDeselect={false}
              w={140}
              onChange={(val) => {
                if (!val) {
                  return;
                }
                const nextSize = Number(val);
                if (Number.isInteger(nextSize) && nextSize >= 1) {
                  updateParams({ state: stateFilter, page: 1, pageSize: nextSize });
                }
              }}
            />

            <Pagination
              total={totalPages}
              value={Math.min(page, totalPages)}
              onChange={(nextPage) => {
                updateParams({ state: stateFilter, page: nextPage, pageSize });
              }}
            />
          </Group>
        </Card>
      )}
    </Stack>
  );
}
