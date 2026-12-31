import { Button, Stack, Table, Text } from '@mantine/core';
import type { EmailSourceBlock } from '@vpm/shared';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import { mailboxKeys, useEmailSource } from '../../queries/mailbox';
import type { ForbiddenHandler } from '../../queries/scoped-query';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';

const TEXT_STYLE = { overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' } as const;

/**
 * Nội dung thư gốc. Chỉ dựng khi người dùng đã bấm xem, vì dựng là gọi API. Nội dung là chữ của
 * người ngoài: luôn đưa vào JSX như chữ thường, không dựng HTML, không biến địa chỉ thành liên kết.
 */
export function EmailSourcePanel({
  emailId,
  isAllowedNow,
  onForbidden,
}: {
  emailId: number;
  isAllowedNow?: () => boolean;
  onForbidden?: ForbiddenHandler;
}) {
  const { t } = useTranslation(['mailbox', 'common', 'errors']);
  const { me } = useSession();
  const denied = useDeniedQuery(mailboxKeys.source(me?.id ?? null, emailId));
  const sourceQuery = useEmailSource(
    emailId,
    denied.deniedError === null,
    isAllowedNow,
    onForbidden,
  );
  const source = toSourceState(sourceQuery, denied);

  if (source.data === undefined) {
    return source.isFailed ? (
      <ErrorState error={denied.deniedError ?? sourceQuery.error} onRetry={source.retry} />
    ) : (
      <LoadingState rows={4} />
    );
  }

  const { blocks, truncated } = source.data;
  return (
    <Stack gap="md" data-testid="email-source-content">
      {source.isFailed ? (
        <AdminAlert
          variant="danger"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={source.retry}
            >
              {t('common:retry')}
            </Button>
          }
        >
          {translateApiError(t, sourceQuery.error)}
        </AdminAlert>
      ) : null}
      {truncated ? (
        <AdminAlert variant="warning" role="status">
          {t('mailbox:detail.source.truncated')}
        </AdminAlert>
      ) : null}
      {blocks.length === 0 ? <Text>{t('mailbox:detail.source.empty')}</Text> : null}
      {blocks.map((block, index) => (
        <SourceBlock
          key={index}
          block={block}
          tableNo={blocks.slice(0, index + 1).filter(({ kind }) => kind === 'table').length}
        />
      ))}
    </Stack>
  );
}

function SourceBlock({ block, tableNo }: { block: EmailSourceBlock; tableNo: number }) {
  const { t } = useTranslation('mailbox');
  switch (block.kind) {
    case 'text':
      return (
        <Stack gap={4} data-testid="email-source-text">
          {block.lines.map((line, index) => (
            <Text key={index} style={TEXT_STYLE}>
              {line}
            </Text>
          ))}
        </Stack>
      );
    case 'hidden_table':
      return (
        <Text size="sm" c={tokens.colors.muted}>
          {t('mailbox:detail.source.hiddenTable', { count: block.row_count })}
        </Text>
      );
    case 'table': {
      const [header = [], ...rows] = block.rows;
      return (
        <Table.ScrollContainer minWidth={Math.max(320, header.length * 140)} type="native">
          <Table
            withTableBorder
            withColumnBorders
            aria-label={t('mailbox:detail.source.tableLabel', { index: tableNo })}
          >
            <Table.Thead
              style={{ backgroundColor: tokens.components['table-header'].backgroundColor }}
            >
              <Table.Tr>
                {header.map((cell, index) => (
                  <Table.Th
                    key={index}
                    style={{ ...TEXT_STYLE, color: tokens.components['table-header'].textColor }}
                  >
                    {cell}
                  </Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((row, rowIndex) => (
                <Table.Tr key={rowIndex}>
                  {row.map((cell, index) => (
                    <Table.Td key={index} style={{ ...TEXT_STYLE, verticalAlign: 'top' }}>
                      {cell}
                    </Table.Td>
                  ))}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      );
    }
  }
}
