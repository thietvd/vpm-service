import { Button, Card, Divider, Group, SimpleGrid, Stack, Table, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import type { ReactNode } from 'react';
import { tokens } from '../../theme/tokens.gen';

export type ResponsiveColumnMobileMode = 'title' | 'meta' | 'hidden';

export interface ResponsiveRecordColumn<T> {
  key: string;
  header: string;
  render: (record: T) => ReactNode;
  mobile: ResponsiveColumnMobileMode;
}

export interface ResponsiveRecordAction<T> {
  key: string;
  label: string;
  ariaLabel?: (record: T) => string;
  onClick: (record: T) => void;
  disabled?: (record: T) => boolean;
  /** Không dựng nút này ở dòng đó. */
  hidden?: (record: T) => boolean;
  icon?: ReactNode;
  variant?: 'default' | 'subtle' | 'light' | 'filled';
}

export interface ResponsiveRecordsProps<T> {
  records: readonly T[];
  getKey: (record: T) => string | number;
  getTestId?: (record: T) => string;
  columns: readonly ResponsiveRecordColumn<T>[];
  actions?: readonly ResponsiveRecordAction<T>[];
  actionsHeader?: string;
  minTableWidth?: number;
}

export function ResponsiveRecords<T>({
  records,
  getKey,
  getTestId,
  columns,
  actions,
  actionsHeader,
  minTableWidth = 640,
}: ResponsiveRecordsProps<T>) {
  const isDesktop = useMediaQuery('(min-width: 48em)', false, {
    getInitialValueInEffect: false,
  });

  const hasActions = actions !== undefined && actions.length > 0;
  const actionsOf = (record: T) =>
    (actions ?? []).filter((action) => action.hidden?.(record) !== true);

  if (isDesktop) {
    return (
      <Card
        style={{
          backgroundColor: tokens.colors.surface,
          borderColor: tokens.colors.border,
        }}
      >
        <Table.ScrollContainer
          minWidth={minTableWidth}
          maxHeight={`calc(100dvh - ${tokens.components.header.height} - 14rem)`}
          type="native"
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
                {columns.map((col) => (
                  <Table.Th
                    key={col.key}
                    style={{
                      color: tokens.components['table-header'].textColor,
                      backgroundColor: tokens.components['table-header'].backgroundColor,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {col.header}
                  </Table.Th>
                ))}
                {hasActions ? (
                  <Table.Th
                    style={{
                      color: tokens.components['table-header'].textColor,
                      backgroundColor: tokens.components['table-header'].backgroundColor,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {actionsHeader ?? null}
                  </Table.Th>
                ) : null}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {records.map((record) => {
                const rowKey = getKey(record);
                const rowActions = actionsOf(record);
                return (
                  <Table.Tr key={rowKey} data-testid={getTestId ? getTestId(record) : undefined}>
                    {columns.map((col) => (
                      <Table.Td key={col.key} style={{ overflowWrap: 'anywhere' }}>
                        {col.render(record)}
                      </Table.Td>
                    ))}
                    {hasActions ? (
                      <Table.Td>
                        {rowActions.length > 0 ? (
                          <Group gap="xs" wrap="nowrap">
                            {rowActions.map((action) => (
                              <Button
                                key={action.key}
                                size="xs"
                                variant={action.variant ?? 'default'}
                                leftSection={action.icon}
                                className="vpm-touch-control"
                                aria-label={
                                  action.ariaLabel ? action.ariaLabel(record) : action.label
                                }
                                disabled={action.disabled ? action.disabled(record) : false}
                                onClick={() => action.onClick(record)}
                              >
                                {action.label}
                              </Button>
                            ))}
                          </Group>
                        ) : null}
                      </Table.Td>
                    ) : null}
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      </Card>
    );
  }

  const titleColumns = columns.filter((col) => col.mobile === 'title');
  const metaColumns = columns.filter((col) => col.mobile === 'meta');

  return (
    <Stack gap="sm">
      {records.map((record) => {
        const rowKey = getKey(record);
        const cardActions = actionsOf(record);
        return (
          <Card
            key={rowKey}
            data-testid={getTestId ? getTestId(record) : undefined}
            style={{
              backgroundColor: tokens.colors.surface,
              borderColor: tokens.colors.border,
            }}
          >
            <Stack gap="sm">
              {titleColumns.length > 0 ? (
                <Stack gap={2} style={{ minWidth: 0 }}>
                  {titleColumns.map((col) => (
                    <Text
                      key={col.key}
                      size="sm"
                      fw={tokens.typography['label-md'].fontWeight}
                      style={{ overflowWrap: 'anywhere' }}
                    >
                      {col.render(record)}
                    </Text>
                  ))}
                </Stack>
              ) : null}

              {metaColumns.length > 0 ? (
                <>
                  {titleColumns.length > 0 ? <Divider color={tokens.colors.border} /> : null}
                  <SimpleGrid cols={1} spacing="xs">
                    {metaColumns.map((col) => (
                      <Stack key={col.key} gap={0} style={{ minWidth: 0 }}>
                        <Text
                          size="xs"
                          fw={tokens.typography['label-sm'].fontWeight}
                          c={tokens.colors.muted}
                        >
                          {col.header}
                        </Text>
                        <Text size="sm" c={tokens.colors.text} style={{ overflowWrap: 'anywhere' }}>
                          {col.render(record)}
                        </Text>
                      </Stack>
                    ))}
                  </SimpleGrid>
                </>
              ) : null}

              {cardActions.length > 0 ? (
                <>
                  <Divider color={tokens.colors.border} />
                  <Group gap="xs" wrap="wrap">
                    {cardActions.map((action) => (
                      <Button
                        key={action.key}
                        variant={action.variant ?? 'default'}
                        leftSection={action.icon}
                        className="vpm-touch-control"
                        style={{
                          minHeight: tokens.spacing['touch-target'],
                          minWidth: tokens.spacing['touch-target'],
                        }}
                        aria-label={action.ariaLabel ? action.ariaLabel(record) : action.label}
                        disabled={action.disabled ? action.disabled(record) : false}
                        onClick={() => action.onClick(record)}
                      >
                        {action.label}
                      </Button>
                    ))}
                  </Group>
                </>
              ) : null}
            </Stack>
          </Card>
        );
      })}
    </Stack>
  );
}
