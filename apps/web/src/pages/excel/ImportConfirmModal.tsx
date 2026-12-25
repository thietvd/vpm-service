import { Checkbox, Stack, Text } from '@mantine/core';
import type { ImportResult } from '@vpm/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import type { ImportRequest } from '../../queries/excel';
import { tokens } from '../../theme/tokens.gen';
import { CHOICE_STYLES } from '../sla/EffectiveFromField';

export interface ImportConfirmModalProps {
  opened: boolean;
  request: ImportRequest;
  /** Kết quả chạy thử. */
  result: ImportResult;
  isSubmitting: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

/** Màn đặt `key` theo lượt mở, nên ô xác nhận của loại module luôn bắt đầu ở trạng thái chưa tích. */
export function ImportConfirmModal({
  opened,
  request,
  result,
  isSubmitting,
  onClose,
  onConfirm,
}: ImportConfirmModalProps) {
  const { t } = useTranslation('excel');
  const [hasAllModules, setHasAllModules] = useState(false);
  const { kind } = request;

  const facts: [string, string | number][] = [
    [t('excel:confirm.file'), request.fileName],
    [t('excel:confirm.kind'), t(`excel:kind.${kind}`)],
    [t('excel:confirm.mode'), t(`excel:mode.${request.mode}`)],
    ...(kind === 'equipment'
      ? [
          [
            t('excel:confirm.branches'),
            request.createMissingBranches
              ? t('excel:confirm.branchesOn', { total: result.branches_created.length })
              : t('excel:confirm.branchesOff'),
          ] satisfies [string, string],
        ]
      : []),
    [t('excel:confirm.rows'), result.valid_rows],
    [t('excel:confirm.skipped'), result.total_rows - result.valid_rows],
  ];

  return (
    <FormModalShell
      opened={opened}
      title={t('excel:confirm.title')}
      isSubmitting={isSubmitting}
      submitLabel={t('excel:confirm.submit')}
      cancelLabel={t('excel:confirm.cancel')}
      submitDisabled={kind === 'modules' && !hasAllModules}
      onClose={onClose}
      onSubmit={onConfirm}
    >
      <Stack component="dl" gap="sm" m={0}>
        {facts.map(([label, value]) => (
          <div key={label}>
            <Text component="dt" size="sm" c={tokens.colors.muted}>
              {label}
            </Text>
            <Text component="dd" m={0} style={{ overflowWrap: 'anywhere' }}>
              {value}
            </Text>
          </div>
        ))}
      </Stack>
      {kind === 'contacts' ? (
        <Text size="sm">{t('excel:confirm.contactsNote')}</Text>
      ) : (
        <AdminAlert variant="warning">{t(`excel:confirm.${kind}Warning`)}</AdminAlert>
      )}
      {kind === 'modules' ? (
        <Checkbox
          label={t('excel:confirm.modulesAck')}
          checked={hasAllModules}
          disabled={isSubmitting}
          aria-required="true"
          styles={CHOICE_STYLES}
          onChange={(event) => setHasAllModules(event.currentTarget.checked)}
        />
      ) : null}
    </FormModalShell>
  );
}
