import { Button, Card, Group, Stack, Text, Title } from '@mantine/core';
import { IconArrowLeft, IconEye, IconEyeOff } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import type { EmailDetailDto, EmailManualEditDto, ParsedEmailV1 } from '@vpm/shared';
import type { TFunction } from 'i18next';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import { dropEmail, mailboxKeys, useEmailMessage } from '../../queries/mailbox';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import {
  EquipmentFacts,
  EquipmentPanelCard,
  type EquipmentFact,
} from '../equipment/EquipmentInfoPanels';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { formatUserDateTime } from '../users/user-helpers';
import { EmailSourcePanel } from './EmailSourcePanel';
import { EmailStateBadge } from './EmailStateBadge';
import { useMailReturn } from './mail-return';
import { codeLabel, repeatLabel } from './mailbox-format';

/** Đổi thư thì dựng lại cả cây, để khung thư gốc và lỗi của thư trước không còn. */
export function EmailDetailPage() {
  const { id } = useParams();
  const emailId = Number(id);
  return (
    <Stack gap="md">
      <BackToListButton />
      <EmailDetail key={emailId} emailId={emailId} />
    </Stack>
  );
}

function BackToListButton() {
  const { t } = useTranslation('mailbox');
  const { isFromQueue, returnToList } = useMailReturn();
  return (
    <Group>
      <Button
        type="button"
        variant="subtle"
        className="vpm-touch-control"
        leftSection={<IconArrowLeft size={16} aria-hidden="true" />}
        onClick={returnToList}
      >
        {t(`mailbox:return.${isFromQueue ? 'toQueue' : 'toMailbox'}`)}
      </Button>
    </Group>
  );
}

function EmailDetail({ emailId }: { emailId: number }) {
  const { t } = useTranslation(['mailbox', 'common', 'errors']);
  const queryClient = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;

  const denied = useDeniedQuery(mailboxKeys.detail(userId, emailId));
  const isDenied = denied.deniedError !== null;
  const emailQuery = useEmailMessage(emailId, !isDenied);
  const source = toSourceState(emailQuery, denied);
  const email = source.data;

  const [isSourceOpen, setIsSourceOpen] = useState(false);
  // Thư vừa ra khỏi phạm vi: thư gốc phải mất theo, và không tự mở lại sau khi thử lại.
  if (isDenied && isSourceOpen) {
    setIsSourceOpen(false);
  }
  useEffect(() => {
    if (isDenied) {
      void dropEmail(queryClient, userId, emailId);
    }
  }, [isDenied, queryClient, userId, emailId]);

  // Chỉ thay cả trang khi chưa có dữ liệu lần nào. Có rồi thì lỗi nền chỉ thêm dải báo.
  if (email === undefined) {
    return source.isFailed ? (
      <ErrorState error={denied.deniedError ?? emailQuery.error} onRetry={source.retry} />
    ) : (
      <LoadingState rows={6} />
    );
  }

  const dash = t('mailbox:emptyValue');
  const { parsed, equipment, manual, ignored, auth_result: auth } = email;
  const headerFacts: EquipmentFact[] = [
    ...(email.reason !== null
      ? [[t('mailbox:detail.reason'), codeLabel(t, 'reasons', email.reason)] as const]
      : []),
    [t('mailbox:detail.receivedAt'), formatUserDateTime(email.received_at, dash)],
    [t('mailbox:detail.sender'), email.sender || dash],
    [t('mailbox:detail.customer'), email.customer?.name ?? dash],
  ];

  return (
    <Stack gap="lg">
      <Group gap="sm" wrap="wrap">
        <Title order={1} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {email.subject || t('mailbox:noSubject')}
        </Title>
        <EmailStateBadge state={email.state} />
      </Group>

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
          {translateApiError(t, emailQuery.error)}
        </AdminAlert>
      ) : null}

      <Card
        data-testid="email-header"
        style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
      >
        <EquipmentFacts facts={headerFacts} />
      </Card>

      <EquipmentPanelCard testId="email-parsed" title={t('mailbox:detail.parsed.title')}>
        {parsed === null ? (
          <Text>{t(`mailbox:detail.parsed.none.${noParsedKey(email)}`)}</Text>
        ) : (
          <EquipmentFacts facts={parsedFacts(t, parsed, email.lifecycle)} />
        )}
      </EquipmentPanelCard>

      <EquipmentPanelCard testId="email-equipment" title={t('mailbox:detail.equipment.title')}>
        {equipment === null ? (
          <Text>{t('mailbox:detail.equipment.none')}</Text>
        ) : (
          <EquipmentFacts
            facts={[
              [t('mailbox:detail.equipment.terminal_no'), equipment.terminal_no ?? dash],
              [t('mailbox:detail.equipment.serial_no'), equipment.serial_no],
              [t('mailbox:detail.equipment.station'), equipment.station.name],
              ...(email.equipment_from !== null
                ? [
                    [
                      t('mailbox:detail.equipment.from'),
                      codeLabel(t, 'equipmentFrom', email.equipment_from),
                    ] as const,
                  ]
                : []),
            ]}
          />
        )}
      </EquipmentPanelCard>

      <EquipmentPanelCard testId="email-contacts" title={t('mailbox:detail.contacts.title')}>
        {parsed === null || parsed.contacts.length === 0 ? (
          <Text>{t('mailbox:detail.contacts.none')}</Text>
        ) : (
          <Stack gap="xs">
            {parsed.contacts.map(({ raw }, index) => (
              <Text key={index} style={{ overflowWrap: 'anywhere' }}>
                {raw}
              </Text>
            ))}
          </Stack>
        )}
      </EquipmentPanelCard>

      {manual !== null ? (
        <EquipmentPanelCard testId="email-manual" title={t('mailbox:detail.manual.title')}>
          <EquipmentFacts facts={manualFacts(t, manual)} />
        </EquipmentPanelCard>
      ) : null}

      {ignored !== null ? (
        <EquipmentPanelCard testId="email-ignored" title={t('mailbox:detail.ignored.title')}>
          <EquipmentFacts
            facts={[
              [t('mailbox:detail.ignored.note'), ignored.note],
              [t('mailbox:detail.ignored.by'), ignored.by?.full_name ?? t('mailbox:unknown')],
              [t('mailbox:detail.ignored.at'), formatUserDateTime(ignored.at, dash)],
            ]}
          />
        </EquipmentPanelCard>
      ) : null}

      <EquipmentPanelCard testId="email-processing" title={t('mailbox:detail.processing.title')}>
        <EquipmentFacts
          facts={[
            [t('mailbox:detail.processing.spf'), auth?.spf ?? dash],
            [t('mailbox:detail.processing.dkim'), auth?.dkim ?? dash],
            [t('mailbox:detail.processing.dmarc'), auth?.dmarc ?? dash],
            [t('mailbox:detail.processing.retry_count'), String(email.retry_count)],
            [
              t('mailbox:detail.processing.last_error'),
              email.last_error === null
                ? t('mailbox:detail.processing.noError')
                : codeLabel(t, 'lastErrors', email.last_error),
            ],
          ]}
        />
      </EquipmentPanelCard>

      <EquipmentPanelCard
        testId="email-source"
        title={t('mailbox:detail.source.title')}
        actions={
          email.has_source ? (
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              aria-expanded={isSourceOpen}
              leftSection={
                isSourceOpen ? (
                  <IconEyeOff size={16} aria-hidden="true" />
                ) : (
                  <IconEye size={16} aria-hidden="true" />
                )
              }
              onClick={() => setIsSourceOpen((open) => !open)}
            >
              {t(`mailbox:detail.source.${isSourceOpen ? 'hide' : 'show'}`)}
            </Button>
          ) : null
        }
      >
        {email.has_source && isSourceOpen ? (
          <EmailSourcePanel emailId={emailId} />
        ) : (
          <Text size="sm" c={tokens.colors.muted}>
            {t(`mailbox:detail.source.${email.has_source ? 'hint' : 'unavailable'}`)}
          </Text>
        )}
      </EquipmentPanelCard>
    </Stack>
  );
}

/** Vì sao chưa có kết quả đọc. */
function noParsedKey({ state, reason }: EmailDetailDto): string {
  switch (state) {
    case 'HANG_DOI_TAY':
      return reason === 'LOI_HE_THONG' ? reason : state;
    case 'MOI':
    case 'LOI':
    case 'BO_QUA':
      return state;
    default:
      return 'other';
  }
}

function parsedFacts(
  t: TFunction,
  parsed: ParsedEmailV1,
  lifecycle: string | null,
): EquipmentFact[] {
  const dash = t('mailbox:emptyValue');
  const label = (field: string) => t(`mailbox:detail.parsed.${field}`);
  const { atm_name: atm, tower, match, warning_flags: flags } = parsed;
  const towerName = codeLabel(t, 'towers', tower.tower);

  const facts: EquipmentFact[] = [
    [label('reference_no'), parsed.reference_no ?? dash],
    [label('step'), parsed.step || dash],
    [label('fault_start_time'), formatUserDateTime(parsed.fault_start_time, dash)],
    [label('terminal_no'), parsed.terminal_no ?? dash],
    [label('atm_name'), [atm.machine_type, atm.location_tag].filter(Boolean).join(' ') || dash],
    [label('address'), parsed.address || dash],
    [label('fault_description'), parsed.fault_description || dash],
    [
      label('tower'),
      tower.tower_inferred
        ? t('mailbox:detail.parsed.towerInferred', { tower: towerName })
        : towerName,
    ],
    [label('lifecycle'), lifecycle === null ? dash : codeLabel(t, 'lifecycles', lifecycle)],
    [label('repeat'), repeatLabel(t, parsed.repeat)],
  ];
  if (tower.tower_note) {
    facts.push([label('tower_note'), tower.tower_note]);
  }
  // Máy chủ bỏ trống hai mục này khi máy ngoài phạm vi, nên trống không có nghĩa là không có gì.
  if (match !== null) {
    facts.push([label('lookup'), codeLabel(t, 'lookupResults', match.result)]);
  }
  if (flags.length > 0) {
    facts.push([
      label('warning_flags'),
      flags.map((flag) => codeLabel(t, 'warningFlags', flag)).join('\n'),
    ]);
  }
  return facts;
}

/** Chỉ các trường đã sửa. `null` là giữ kết quả máy đọc. */
function manualFacts(t: TFunction, manual: EmailManualEditDto): EquipmentFact[] {
  const dash = t('mailbox:emptyValue');
  const { equipment } = manual;
  const edited: [label: string, value: string | null][] = [
    [
      t('mailbox:detail.manual.equipment'),
      manual.equipment_hidden
        ? t('mailbox:detail.manual.equipmentHidden')
        : equipment && `${equipment.terminal_no ?? equipment.serial_no}\n${equipment.station.name}`,
    ],
    [t('mailbox:detail.parsed.reference_no'), manual.reference_no],
    [
      t('mailbox:detail.parsed.fault_start_time'),
      manual.fault_start_time && formatUserDateTime(manual.fault_start_time, dash),
    ],
    [t('mailbox:detail.parsed.fault_description'), manual.fault_description],
    [t('mailbox:detail.parsed.tower'), manual.tower && codeLabel(t, 'towers', manual.tower)],
    [t('mailbox:detail.manual.contact_name'), manual.contact_name],
    [t('mailbox:detail.manual.contact_phone'), manual.contact_phone],
  ];
  return [
    ...edited.filter((fact): fact is [string, string] => fact[1] !== null),
    [t('mailbox:detail.manual.edited_by'), manual.edited_by?.full_name ?? t('mailbox:unknown')],
    [t('mailbox:detail.manual.edited_at'), formatUserDateTime(manual.edited_at, dash)],
  ];
}
