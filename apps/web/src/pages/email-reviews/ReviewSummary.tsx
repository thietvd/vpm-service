import { Anchor, Badge, Card, Group, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { IconAlertTriangle, IconCheck, IconMinus } from '@tabler/icons-react';
import { REVIEW_TARGET, type EmailReviewSummaryDto } from '@vpm/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { tokens } from '../../theme/tokens.gen';
import { formatReviewRate } from './review-draft';

export interface ReviewSummaryProps {
  summary: EmailReviewSummaryDto;
}

export function ReviewSummary({ summary }: ReviewSummaryProps) {
  const { t, i18n } = useTranslation(['mailbox']);
  const verdict = summary.meets_target === null ? 'empty' : summary.meets_target ? 'pass' : 'fail';

  const verdictStyle =
    verdict === 'pass'
      ? {
          bg: tokens.colors['success-soft'],
          color: tokens.colors.success,
          icon: <IconCheck size={14} aria-hidden="true" />,
        }
      : verdict === 'fail'
        ? {
            bg: tokens.colors['danger-soft'],
            color: tokens.colors.danger,
            icon: <IconAlertTriangle size={14} aria-hidden="true" />,
          }
        : {
            bg: tokens.colors.background,
            color: tokens.colors.muted,
            icon: <IconMinus size={14} aria-hidden="true" />,
          };

  return (
    <Card
      data-testid="email-reviews-summary"
      style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
    >
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
          <Stack gap={2} style={{ minWidth: 0 }}>
            <Title order={2} size="h4">
              {t('mailbox:reviews.summary.title')}
            </Title>
            <Text size="sm" fw={600} data-testid="review-summary-checked">
              {t('mailbox:reviews.summary.checked', {
                reviewed: summary.reviewed,
                total: summary.total,
              })}
            </Text>
            <Text size="xs" c={tokens.colors.muted} data-testid="review-summary-counts">
              {t('mailbox:reviews.summary.counts', {
                unreviewed: summary.unreviewed,
                stale: summary.stale,
              })}{' '}
              · {t('mailbox:reviews.summary.target')}
            </Text>
          </Stack>
          <Badge
            size="lg"
            variant="light"
            leftSection={verdictStyle.icon}
            data-testid="review-summary-verdict"
            styles={{
              root: {
                backgroundColor: verdictStyle.bg,
                color: verdictStyle.color,
                textTransform: 'none',
              },
            }}
          >
            {t(`mailbox:reviews.summary.verdict.${verdict}`)}
          </Badge>
        </Group>

        <SimpleGrid cols={{ base: 2, sm: 4, lg: 7 }} spacing="sm">
          {summary.fields.map((field) => {
            const total = field.correct + field.wrong;
            const rateText = formatReviewRate(
              i18n.language,
              field.field === 'tower' ? summary.fields[1]! : field,
            );
            const hasRate = field.rate !== null;
            const isBelow = field.required && hasRate && field.rate! < REVIEW_TARGET;
            const isMet = field.required && hasRate && field.rate! >= REVIEW_TARGET;
            return (
              <Card
                key={field.field}
                padding="sm"
                withBorder
                data-testid={`review-summary-field-${field.field}`}
                style={{
                  backgroundColor: isBelow
                    ? tokens.colors['danger-soft']
                    : tokens.colors.background,
                  borderColor: isBelow ? tokens.colors.danger : tokens.colors.border,
                }}
              >
                <Stack gap={4}>
                  <Group justify="space-between" gap={4} wrap="nowrap">
                    <Text
                      size="xs"
                      fw={600}
                      data-testid={`review-summary-label-${field.field}`}
                      style={{ overflowWrap: 'anywhere' }}
                    >
                      {t(`mailbox:reviews.fields.${field.field}`)}
                      {field.required ? ' *' : ''}
                    </Text>
                    {isMet ? (
                      <IconCheck
                        size={14}
                        aria-hidden="true"
                        style={{ color: tokens.colors.success, flexShrink: 0 }}
                      />
                    ) : isBelow ? (
                      <IconAlertTriangle
                        size={14}
                        aria-hidden="true"
                        style={{ color: tokens.colors.danger, flexShrink: 0 }}
                      />
                    ) : null}
                  </Group>
                  <Text
                    size="lg"
                    fw={700}
                    c={
                      isBelow
                        ? tokens.colors.danger
                        : isMet
                          ? tokens.colors.success
                          : tokens.colors.text
                    }
                    data-testid={`review-summary-rate-${field.field}`}
                  >
                    {rateText}
                  </Text>
                  <Text
                    size="xs"
                    c={tokens.colors.muted}
                    data-testid={`review-summary-count-${field.field}`}
                  >
                    {t('mailbox:reviews.summary.fieldCount', {
                      correct: field.correct,
                      total,
                    })}
                  </Text>
                  <Text
                    size="xs"
                    c={tokens.colors.muted}
                    data-testid={`review-summary-required-${field.field}`}
                  >
                    {t(
                      field.required
                        ? 'mailbox:reviews.summary.required'
                        : 'mailbox:reviews.summary.optional',
                    )}
                  </Text>
                </Stack>
              </Card>
            );
          })}
        </SimpleGrid>

        {summary.unmatched > 0 ? (
          <AdminAlert variant="warning" role="status">
            <Group
              justify="space-between"
              align="center"
              wrap="wrap"
              gap="sm"
              data-testid="review-summary-unmatched"
            >
              <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                {t('mailbox:reviews.summary.unmatched', { count: summary.unmatched })}
              </Text>
              <Anchor
                component={Link}
                to="/hang-doi-thu"
                className="vpm-touch-control"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  fontWeight: 600,
                }}
              >
                {t('mailbox:reviews.summary.openQueue')}
              </Anchor>
            </Group>
          </AdminAlert>
        ) : null}

        {summary.unknown_line > 0 ? (
          <AdminAlert variant="warning" role="status">
            <Text
              size="sm"
              data-testid="review-summary-unknown-line"
              style={{ overflowWrap: 'anywhere' }}
            >
              {t('mailbox:reviews.summary.unknownLine', { count: summary.unknown_line })}
            </Text>
          </AdminAlert>
        ) : null}
      </Stack>
    </Card>
  );
}
