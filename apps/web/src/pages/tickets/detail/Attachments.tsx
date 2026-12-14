import { Badge, Card, Group, Image, SimpleGrid, Stack, Text } from '@mantine/core';
import type { TicketDetail } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../../components/EmptyState';
import { SignatureView } from '../../../components/SignatureView';
import { tokens } from '../../../theme/tokens.gen';
import { formatVnDateTime } from '../format';

export interface TicketDetailBlockProps {
  ticket: TicketDetail;
}

export function Attachments({ ticket }: TicketDetailBlockProps) {
  const { t } = useTranslation(['coord', 'ticket']);
  const dash = t('ticket:emptyValue');

  return (
    <Stack gap="lg">
      <Stack gap="sm">
        <Text size="sm" fw={tokens.typography['label-md'].fontWeight} c={tokens.colors.text}>
          {t('coord:detail.photosTitle')}
        </Text>
        {ticket.files.length === 0 ? (
          <EmptyState message={t('coord:detail.emptyPhotos')} />
        ) : (
          <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="md">
            {ticket.files.map((file) => (
              <Card
                key={file.id}
                p="xs"
                radius="md"
                style={{
                  backgroundColor: tokens.colors.surface,
                  borderColor: tokens.colors.border,
                }}
              >
                <Image
                  src={file.url}
                  alt={t('coord:detail.photoAlt', { id: file.id })}
                  radius="sm"
                  h={140}
                  fit="cover"
                />
              </Card>
            ))}
          </SimpleGrid>
        )}
      </Stack>

      <Stack gap="sm">
        <Text size="sm" fw={tokens.typography['label-md'].fontWeight} c={tokens.colors.text}>
          {t('coord:detail.signsTitle')}
        </Text>
        {ticket.signs.length === 0 ? (
          <EmptyState message={t('coord:detail.emptySigns')} />
        ) : (
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
            {ticket.signs.map((sign) => (
              <Card
                key={sign.id}
                radius="lg"
                p="md"
                style={{
                  backgroundColor: tokens.colors.background,
                  borderColor: tokens.colors.border,
                }}
              >
                <Stack gap="xs">
                  <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                    <Group gap="xs" wrap="wrap">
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
                        {t(`coord:detail.signStage.${sign.stage}`)}
                      </Badge>
                      <Badge
                        variant="light"
                        radius="xl"
                        styles={{
                          root: {
                            backgroundColor: tokens.colors.surface,
                            color: tokens.colors.text,
                            textTransform: 'none',
                          },
                        }}
                      >
                        {t(`coord:detail.signerType.${sign.signer_type}`)}
                      </Badge>
                    </Group>

                    {sign.invalidated_at ? (
                      <Badge
                        variant="light"
                        radius="xl"
                        styles={{
                          root: {
                            backgroundColor: tokens.colors['danger-soft'],
                            color: tokens.colors.danger,
                            textTransform: 'none',
                          },
                        }}
                      >
                        {t('coord:detail.signInvalidated', {
                          time: formatVnDateTime(sign.invalidated_at, dash),
                        })}
                      </Badge>
                    ) : null}
                  </Group>

                  <SignatureView path_d={sign.path_d} />

                  <Stack gap={0}>
                    <Text
                      size="sm"
                      fw={tokens.typography['label-md'].fontWeight}
                      c={tokens.colors.text}
                    >
                      {sign.signer_name ?? dash}
                    </Text>
                    <Text size="xs" c={tokens.colors.muted}>
                      {[sign.signer_position, sign.signer_phone].filter(Boolean).join(' · ') ||
                        dash}
                    </Text>
                    <Text
                      size="xs"
                      c={tokens.colors.muted}
                      style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
                    >
                      {t('coord:detail.signSignedAt', {
                        time: formatVnDateTime(sign.signed_at, dash),
                      })}
                    </Text>
                  </Stack>
                </Stack>
              </Card>
            ))}
          </SimpleGrid>
        )}
      </Stack>
    </Stack>
  );
}
