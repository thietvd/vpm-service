import { Box, Card, Group, Pagination, Stack, Text, Title } from '@mantine/core';
import { IconChevronRight } from '@tabler/icons-react';
import { ApiRequestError } from '@vpm/api-client';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { StatusBadge } from '../../components/StatusBadge';
import { useListBankApprovals } from '../../queries/approvals';
import { tokens } from '../../theme/tokens.gen';
import { formatVnDateTime } from '../tickets/format';

const PAGE_SIZE = 20;

function isTemporaryReloadError(error: Error): boolean {
  if (error instanceof ApiRequestError) {
    return error.status === 408 || (error.status >= 500 && error.status < 600);
  }
  return error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError';
}

export function BankSignListPage() {
  const { t } = useTranslation(['bank', 'ticket']);
  const [page, setPage] = useState(1);

  const { data, isPending, isError, error, refetch } = useListBankApprovals({
    page,
    page_size: PAGE_SIZE,
  });

  const dash = t('ticket:emptyValue');
  const keepList = Boolean(data) && isError && isTemporaryReloadError(error);

  return (
    <Box w="100%" mx="auto" style={{ maxWidth: tokens.spacing['ktv-column'] }}>
      <Stack gap="md">
        <Stack gap={4}>
          <Title order={1}>{t('bank:list.title')}</Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('bank:list.subtitle')}
          </Text>
        </Stack>

        {isPending ? (
          <LoadingState rows={4} />
        ) : (isError && !keepList) || !data ? (
          <ErrorState
            error={error}
            onRetry={() => {
              void refetch();
            }}
          />
        ) : (
          <Stack gap="md">
            {keepList ? (
              <ErrorState
                error={error}
                onRetry={() => {
                  void refetch();
                }}
              />
            ) : null}

            <Text
              size="sm"
              fw={tokens.typography['label-md'].fontWeight}
              c={tokens.colors.muted}
              style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
            >
              {t('bank:list.total', { total: data.total })}
            </Text>

            {data.items.length === 0 ? (
              <Card
                style={{
                  backgroundColor: tokens.colors.surface,
                  borderColor: tokens.colors.border,
                }}
              >
                <EmptyState message={t('bank:list.empty')} />
              </Card>
            ) : (
              <Stack gap="sm">
                {data.items.map((item) => (
                  <Card
                    key={item.id}
                    component={Link}
                    to={`/ky-xac-nhan/${item.id}`}
                    data-ticket-no={item.ticket_no}
                    className="vpm-touch-control"
                    style={{
                      backgroundColor: tokens.colors.surface,
                      borderColor: tokens.colors.border,
                      textDecoration: 'none',
                      color: tokens.colors.text,
                      display: 'block',
                      overflow: 'hidden',
                    }}
                  >
                    <Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
                      <Stack gap="xs" style={{ minWidth: 0, flex: 1 }}>
                        <Group gap="xs" wrap="wrap" align="center">
                          <Text
                            fw={tokens.typography['title-md'].fontWeight}
                            fz={tokens.typography['title-md'].fontSize}
                            c={tokens.colors.text}
                            style={{
                              fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                              overflowWrap: 'anywhere',
                            }}
                          >
                            {item.ticket_no}
                          </Text>
                          <StatusBadge status={item.status} />
                        </Group>

                        <Text
                          size="md"
                          fw={tokens.typography['label-md'].fontWeight}
                          c={tokens.colors.text}
                          style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
                        >
                          {item.branch_name}
                        </Text>

                        <Text
                          size="sm"
                          c={tokens.colors.muted}
                          style={{
                            fontFamily: tokens.typography['code-sm'].fontFamily,
                            overflowWrap: 'anywhere',
                            wordBreak: 'break-word',
                          }}
                        >
                          {[item.serial_no, item.terminal_no].filter(Boolean).join(' · ')}
                        </Text>

                        <Text
                          size="sm"
                          c={tokens.colors.muted}
                          style={{
                            fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {t('bank:list.callInLabel')}
                          {': '}
                          {formatVnDateTime(item.call_in_time, dash)}
                        </Text>
                      </Stack>

                      <IconChevronRight
                        size={20}
                        color={tokens.colors.muted}
                        style={{ flexShrink: 0, marginTop: 4 }}
                        aria-hidden="true"
                      />
                    </Group>
                  </Card>
                ))}
              </Stack>
            )}

            {data.total > PAGE_SIZE ? (
              <Group justify="center">
                <Pagination
                  total={Math.ceil(data.total / PAGE_SIZE)}
                  value={page}
                  onChange={setPage}
                  classNames={{ control: 'vpm-touch-control' }}
                  styles={{
                    control: {
                      minWidth: tokens.spacing['touch-target'],
                      minHeight: tokens.spacing['touch-target'],
                    },
                  }}
                  getControlProps={(control) => ({
                    'aria-label': t(`bank:list.pagination.${control}`),
                  })}
                  getItemProps={(p) => ({
                    'aria-label': t('bank:list.pagination.page', { page: p }),
                  })}
                />
              </Group>
            ) : null}
          </Stack>
        )}
      </Stack>
    </Box>
  );
}
