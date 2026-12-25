import {
  Box,
  Button,
  Card,
  Checkbox,
  FileInput,
  Group,
  List,
  Radio,
  SegmentedControl,
  Stack,
  Text,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconDownload, IconFileSpreadsheet } from '@tabler/icons-react';
import { IMPORT_KINDS, type ImportKind } from '@vpm/api-client';
import type { ExcelImportMode } from '@vpm/shared';
import { useId, useRef, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { tokens } from '../../theme/tokens.gen';
import { CHOICE_STYLES } from '../sla/EffectiveFromField';
import { missingPermissionText } from '../users/user-helpers';
import { describeTemplateError } from './import-errors';
import { canCheck, type ImportState } from './import-state';

/** Chế độ an toàn đứng trước, vì là mặc định. */
const MODES: readonly ExcelImportMode[] = ['ALL_OR_NOTHING', 'VALID_ONLY'];

const CARD_STYLE = { backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border };
const SEGMENT_STYLES = {
  label: {
    minHeight: tokens.spacing['touch-target'],
    minWidth: tokens.spacing['touch-target'],
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
};
/** Có dòng mô tả bên dưới nên nút tròn, ô tích phải ngang với nhãn, không ngang giữa cả khối. */
const OPTION_STYLES = {
  ...CHOICE_STYLES,
  body: { width: '100%', alignItems: 'flex-start' },
  inner: { height: tokens.spacing['touch-target'], display: 'flex', alignItems: 'center' },
};
const FILE_CLASS_NAMES = { input: 'vpm-touch-input', wrapper: 'vpm-touch-password-wrapper' };
/** Dấu xóa mặc định bằng 70% nút, nên ở điện thoại quá to so với biểu tượng tệp. */
const CLEAR_ICON_STYLE = { '--cb-icon-size': '18px' } as CSSProperties;
const FILE_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

export interface ImportOptionsFormProps {
  state: ImportState;
  /** Đang chạy, hoặc lượt trước chưa xong hay chưa được xác nhận. */
  locked: boolean;
  /** `id` của lời báo vì sao form đang khóa. */
  lockReasonId?: string;
  canCreateBranches: boolean;
  canViewSensitive: boolean;
  isDownloadingTemplate: boolean;
  /** Lỗi gốc, dịch lúc dựng. `null` là không có lỗi. */
  templateError: unknown;
  onKindChange: (kind: ImportKind) => void;
  onModeChange: (mode: ExcelImportMode) => void;
  onCreateBranchesChange: (value: boolean) => void;
  onFileChange: (file: File | null) => void;
  onDownloadTemplate: () => void;
  onCheck: () => void;
}

export function ImportOptionsForm({
  state,
  locked,
  lockReasonId,
  canCreateBranches,
  canViewSensitive,
  isDownloadingTemplate,
  templateError,
  onKindChange,
  onModeChange,
  onCreateBranchesChange,
  onFileChange,
  onDownloadTemplate,
  onCheck,
}: ImportOptionsFormProps) {
  const { t } = useTranslation(['excel', 'errors', 'common', 'users']);
  const isDesktop = useMediaQuery('(min-width: 48em)', false, { getInitialValueInEffect: false });
  const kindLabelId = useId();
  const resetFileRef = useRef<() => void>(null);
  const { kind, mode, file, fileProblem } = state;

  const changeKind = (value: string) => {
    const next = IMPORT_KINDS.find((item) => item === value);
    if (next !== undefined) {
      onKindChange(next);
    }
  };
  const changeMode = (value: string) => {
    const next = MODES.find((item) => item === value);
    if (next !== undefined) {
      onModeChange(next);
    }
  };
  const changeFile = (next: File | null) => {
    onFileChange(next);
    // Còn giữ tên cũ thì trình duyệt không báo khi chọn lại đúng tệp đó.
    resetFileRef.current?.();
  };

  return (
    <>
      <Card style={CARD_STYLE}>
        <Stack gap="md">
          <Stack gap="xs">
            <Text id={kindLabelId} size="sm" fw={tokens.typography['label-md'].fontWeight}>
              {t('excel:kind.label')}
            </Text>
            <SegmentedControl
              aria-labelledby={kindLabelId}
              data={IMPORT_KINDS.map((item) => ({ value: item, label: t(`excel:kind.${item}`) }))}
              value={kind}
              disabled={locked}
              orientation={isDesktop ? 'horizontal' : 'vertical'}
              fullWidth={!isDesktop}
              styles={SEGMENT_STYLES}
              style={isDesktop ? { alignSelf: 'flex-start' } : undefined}
              onChange={changeKind}
            />
          </Stack>
          {kind === 'modules' ? (
            <AdminAlert variant="warning">{t('excel:confirm.modulesWarning')}</AdminAlert>
          ) : null}
          <List size="sm" spacing="xs">
            <List.Item>{t(`excel:kind.hint.${kind}`)}</List.Item>
            <List.Item>{t('excel:kind.textHint')}</List.Item>
          </List>
          <Group>
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              loading={isDownloadingTemplate}
              leftSection={<IconDownload size={16} aria-hidden="true" />}
              onClick={onDownloadTemplate}
            >
              {t('excel:template.download')}
            </Button>
          </Group>
          {templateError !== null ? (
            <Box data-testid="import-template-error">
              <AdminAlert variant="danger">{describeTemplateError(t, templateError)}</AdminAlert>
            </Box>
          ) : null}
        </Stack>
      </Card>

      <Card style={CARD_STYLE}>
        <Stack gap="md">
          <FileInput
            label={t('excel:file.label')}
            description={t('excel:file.description')}
            placeholder={t('excel:file.placeholder')}
            accept=".xlsx"
            value={file}
            disabled={locked}
            error={fileProblem !== null ? t(`excel:file.problem.${fileProblem}`) : undefined}
            clearable
            clearButtonProps={{
              'aria-label': t('excel:file.clear'),
              className: 'vpm-touch-control',
              style: CLEAR_ICON_STYLE,
              disabled: locked,
            }}
            leftSection={<IconFileSpreadsheet size={16} aria-hidden="true" />}
            resetRef={resetFileRef}
            classNames={FILE_CLASS_NAMES}
            styles={FILE_STYLES}
            onChange={changeFile}
          />
          {kind === 'equipment' && !canViewSensitive ? (
            <Text size="sm" c={tokens.colors.muted}>
              {t('excel:file.sensitiveHint')}
            </Text>
          ) : null}
          <Radio.Group label={t('excel:mode.label')} value={mode} onChange={changeMode}>
            {MODES.map((item) => (
              <Radio
                key={item}
                value={item}
                label={t(`excel:mode.${item}`)}
                description={t(`excel:mode.${item}_hint`)}
                disabled={locked}
                styles={OPTION_STYLES}
              />
            ))}
          </Radio.Group>
          {kind === 'equipment' ? (
            <Checkbox
              label={t('excel:branches.label')}
              description={
                canCreateBranches
                  ? t('excel:branches.description')
                  : missingPermissionText(t, 'customer.manage')
              }
              checked={state.createMissingBranches}
              disabled={locked || !canCreateBranches}
              styles={OPTION_STYLES}
              onChange={(event) => onCreateBranchesChange(event.currentTarget.checked)}
            />
          ) : null}
          <Group>
            <Button
              type="button"
              className="vpm-touch-control"
              disabled={locked || !canCheck(state)}
              loading={state.phase === 'checking'}
              aria-describedby={lockReasonId}
              onClick={onCheck}
            >
              {t('excel:actions.check')}
            </Button>
          </Group>
        </Stack>
      </Card>
    </>
  );
}
