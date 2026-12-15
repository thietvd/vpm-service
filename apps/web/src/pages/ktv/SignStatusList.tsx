import { Badge, Button, Card, Group, Stack, Text } from '@mantine/core';
import { IconCheck, IconClock, IconPencil } from '@tabler/icons-react';
import type { TicketSign } from '@vpm/api-client';
import type { SignatureStage } from '@vpm/shared';
import { useTranslation } from 'react-i18next';
import { SignatureView } from '../../components/SignatureView';
import { tokens } from '../../theme/tokens.gen';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

function formatVnDateTime(iso: string): string {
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

export interface SignStatusListProps {
  signatureStage: SignatureStage;
  signs: readonly TicketSign[];
  canSignField: boolean;
  onSign?: (signerType: 'ENG' | 'CUSTOMER') => void;
}

export function SignStatusList({
  signatureStage,
  signs,
  canSignField,
  onSign,
}: SignStatusListProps) {
  const { t } = useTranslation('ktv');

  const showFieldRows = signatureStage === 'BEFORE_SUBMIT' || signatureStage === 'BOTH';
  const showBankRow = signatureStage === 'BOTH' || signatureStage === 'AT_APPROVAL';
  // BOTH: chữ ký cán bộ tại chỗ là tùy chọn; vắng mặt thì ký trên app ở bước chờ duyệt.
  const customerFieldOptional = signatureStage === 'BOTH';

  const activeEngSign =
    signs.find(
      (s) => s.stage === 'SOLVED' && s.signer_type === 'ENG' && s.invalidated_at === null,
    ) ?? null;
  const activeCustomerSign =
    signs.find(
      (s) => s.stage === 'SOLVED' && s.signer_type === 'CUSTOMER' && s.invalidated_at === null,
    ) ?? null;
  const activeApprovalSign =
    signs.find(
      (s) => s.stage === 'APPROVAL' && s.signer_type === 'CUSTOMER' && s.invalidated_at === null,
    ) ?? null;

  return (
    <Card
      id="sign-section"
      data-testid="sign-status-list"
      style={{
        backgroundColor: tokens.colors.surface,
        borderColor: tokens.colors.border,
      }}
    >
      <Stack gap="md">
        <Text
          fw={tokens.typography['title-md'].fontWeight}
          style={{ fontSize: tokens.typography['title-md'].fontSize, color: tokens.colors.text }}
        >
          {t('signatures.title')}
        </Text>

        {showFieldRows ? (
          <Stack gap="sm">
            <Stack
              gap="xs"
              p="md"
              style={{
                borderRadius: tokens.rounded.md,
                border: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
              }}
            >
              <Group justify="space-between" align="center" wrap="wrap" gap="sm">
                <Group gap="xs" wrap="nowrap">
                  <Badge
                    variant="filled"
                    leftSection={
                      activeEngSign ? (
                        <IconCheck size={14} aria-hidden="true" />
                      ) : (
                        <IconClock size={14} aria-hidden="true" />
                      )
                    }
                    styles={{
                      root: {
                        backgroundColor: activeEngSign
                          ? tokens.colors['success-soft']
                          : tokens.colors['warning-soft'],
                        color: activeEngSign ? tokens.colors.success : tokens.colors.warning,
                        borderRadius: tokens.rounded.full,
                        textTransform: 'none',
                      },
                    }}
                  >
                    {activeEngSign ? t('signatures.engSigned') : t('signatures.engUnsigned')}
                  </Badge>
                </Group>

                {canSignField && onSign ? (
                  <Button
                    type="button"
                    size="sm"
                    variant={activeEngSign ? 'outline' : 'filled'}
                    className="vpm-touch-control"
                    data-testid="sign-btn-ENG"
                    leftSection={<IconPencil size={16} aria-hidden="true" />}
                    aria-label={
                      activeEngSign ? t('signatures.resignEngAria') : t('signatures.signEngAria')
                    }
                    onClick={() => onSign('ENG')}
                  >
                    {activeEngSign ? t('signatures.resignAction') : t('signatures.signAction')}
                  </Button>
                ) : null}
              </Group>

              {activeEngSign ? (
                <Stack gap="xs">
                  <Text
                    style={{
                      fontSize: tokens.typography['body-sm'].fontSize,
                      color: tokens.colors.muted,
                      fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                    }}
                  >
                    {[activeEngSign.signer_name, formatVnDateTime(activeEngSign.signed_at)]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                  <SignatureView path_d={activeEngSign.path_d} />
                </Stack>
              ) : null}
            </Stack>

            <Stack
              gap="xs"
              p="md"
              style={{
                borderRadius: tokens.rounded.md,
                border: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
              }}
            >
              <Group justify="space-between" align="center" wrap="wrap" gap="sm">
                <Group gap="xs" wrap="nowrap">
                  <Badge
                    variant="filled"
                    leftSection={
                      activeCustomerSign ? (
                        <IconCheck size={14} aria-hidden="true" />
                      ) : (
                        <IconClock size={14} aria-hidden="true" />
                      )
                    }
                    styles={{
                      root: {
                        backgroundColor: activeCustomerSign
                          ? tokens.colors['success-soft']
                          : tokens.colors['warning-soft'],
                        color: activeCustomerSign ? tokens.colors.success : tokens.colors.warning,
                        borderRadius: tokens.rounded.full,
                        textTransform: 'none',
                      },
                    }}
                  >
                    {activeCustomerSign
                      ? t('signatures.customerSigned')
                      : t('signatures.customerUnsigned')}
                  </Badge>
                </Group>

                {canSignField && onSign ? (
                  <Button
                    type="button"
                    size="sm"
                    variant={activeCustomerSign ? 'outline' : 'filled'}
                    className="vpm-touch-control"
                    data-testid="sign-btn-CUSTOMER"
                    leftSection={<IconPencil size={16} aria-hidden="true" />}
                    aria-label={
                      activeCustomerSign
                        ? t('signatures.resignCustomerAria')
                        : t('signatures.signCustomerAria')
                    }
                    onClick={() => onSign('CUSTOMER')}
                  >
                    {activeCustomerSign ? t('signatures.resignAction') : t('signatures.signAction')}
                  </Button>
                ) : null}
              </Group>

              {!activeCustomerSign && customerFieldOptional ? (
                <Text
                  style={{
                    fontSize: tokens.typography['body-sm'].fontSize,
                    color: tokens.colors.muted,
                  }}
                >
                  {t('signatures.customerOptionalHint')}
                </Text>
              ) : null}

              {activeCustomerSign ? (
                <Stack gap="xs">
                  <Text
                    style={{
                      fontSize: tokens.typography['body-sm'].fontSize,
                      color: tokens.colors.muted,
                      fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                    }}
                  >
                    {[
                      activeCustomerSign.signer_name,
                      activeCustomerSign.signer_position,
                      activeCustomerSign.signer_phone,
                      formatVnDateTime(activeCustomerSign.signed_at),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                  <SignatureView path_d={activeCustomerSign.path_d} />
                </Stack>
              ) : null}
            </Stack>
          </Stack>
        ) : null}

        {showBankRow ? (
          <Stack
            gap="xs"
            p="md"
            style={{
              borderRadius: tokens.rounded.md,
              border: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
              backgroundColor: tokens.colors.background,
            }}
          >
            <Group gap="xs" wrap="wrap">
              <Badge
                variant="filled"
                leftSection={
                  activeApprovalSign ? (
                    <IconCheck size={14} aria-hidden="true" />
                  ) : (
                    <IconClock size={14} aria-hidden="true" />
                  )
                }
                styles={{
                  root: {
                    backgroundColor: activeApprovalSign
                      ? tokens.colors['success-soft']
                      : tokens.colors['info-soft'],
                    color: activeApprovalSign ? tokens.colors.success : tokens.colors.info,
                    borderRadius: tokens.rounded.full,
                    textTransform: 'none',
                  },
                }}
              >
                {activeApprovalSign ? t('signatures.bankSigned') : t('signatures.bankPending')}
              </Badge>
            </Group>
            {activeApprovalSign ? (
              <Stack gap="xs">
                <Text
                  style={{
                    fontSize: tokens.typography['body-sm'].fontSize,
                    color: tokens.colors.muted,
                    fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                  }}
                >
                  {[
                    activeApprovalSign.signer_name,
                    activeApprovalSign.signer_position,
                    formatVnDateTime(activeApprovalSign.signed_at),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
                <SignatureView path_d={activeApprovalSign.path_d} />
              </Stack>
            ) : null}
          </Stack>
        ) : null}
      </Stack>
    </Card>
  );
}
