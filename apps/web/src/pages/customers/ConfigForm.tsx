import {
  ActionIcon,
  Button,
  Checkbox,
  Group,
  Input,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { BANK_NOTIFY_EVENTS, type CustomerConfigDto, type D10ReviewRule } from '@vpm/shared';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { tokens } from '../../theme/tokens.gen';
import type { LatestRecord } from '../users/useLatestRecord';
import {
  CONFIG_LIST_PATHS,
  configErrorFields,
  emptyEmailRow,
  emptyRuleRow,
  validateConfigDraft,
  type ConfigDraft,
  type EmailRow,
  type RuleRow,
} from './customer-config-form';
import { useFieldErrors } from './useFieldErrors';
import { ConflictAlert } from './WriteFeedback';

const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };
const CHECKBOX_STYLES = {
  root: { minHeight: tokens.spacing['touch-target'], display: 'flex', alignItems: 'center' },
  body: { width: '100%', alignItems: 'center' },
  labelWrapper: { flex: 1, minWidth: 0 },
  label: {
    display: 'flex',
    alignItems: 'center',
    minHeight: tokens.spacing['touch-target'],
    minWidth: tokens.spacing['touch-target'],
    width: '100%',
  },
} as const;
const REMOVE_VARS = () => ({
  root: {
    '--ai-color': tokens.components['button-danger'].textColor,
    '--ai-hover': tokens.components['button-danger-hover'].backgroundColor,
    '--ai-hover-color': tokens.components['button-danger-hover'].textColor,
  },
});
const RULE_MATCHES: readonly D10ReviewRule['match'][] = ['prefix', 'contains'];

/** Lỗi của lần gửi gần nhất, kèm các ô có lúc gửi để nối đúng đường dẫn máy chủ trả về. */
export interface ConfigFailure {
  error: unknown;
  fields: string[];
}

export interface ConfigFormProps {
  /** Nháp đang hiện. Màn cha đặt `key` theo số này, và bỏ lời gọi mang số cũ. */
  draftSeq: number;
  draft: ConfigDraft;
  isDefault: boolean;
  isLocked: boolean;
  isSaving: boolean;
  canSave: boolean;
  canDiscard: boolean;
  failure: ConfigFailure | null;
  /** Khác `null` khi máy chủ đã báo lệch phiên bản. */
  conflict: (LatestRecord<CustomerConfigDto> & { reload: () => void }) | null;
  onChange: (draftSeq: number, update: (draft: ConfigDraft) => ConfigDraft) => void;
  onSave: (draftSeq: number) => void;
  onDiscard: (draftSeq: number) => void;
  onLoadLatest: (draftSeq: number, latest: CustomerConfigDto) => void;
}

type ListName = 'to' | 'cc' | 'rules';

export function ConfigForm({
  draftSeq,
  draft,
  isDefault,
  isLocked,
  isSaving,
  canSave,
  canDiscard,
  failure,
  conflict,
  onChange,
  onSave,
  onDiscard,
  onLoadLatest,
}: ConfigFormProps) {
  const { t } = useTranslation('customers');
  const errors = useFieldErrors<string>(failure?.fields ?? [], failure?.error ?? null);

  // Thêm, xóa dòng làm lệch chỉ số, nên lỗi cũ của cả danh sách không còn đúng chỗ.
  const clearList = (list: ListName) => {
    const path = CONFIG_LIST_PATHS[list];
    errors.clear(
      ...configErrorFields(draft).filter((field) => field === path || field.startsWith(`${path}.`)),
    );
  };
  const addRow = (list: ListName) => {
    onChange(draftSeq, (prev) =>
      list === 'rules'
        ? { ...prev, rules: [...prev.rules, emptyRuleRow()] }
        : { ...prev, [list]: [...prev[list], emptyEmailRow()] },
    );
    clearList(list);
  };
  const removeRow = (list: ListName, rowId: string) => {
    onChange(draftSeq, (prev) => ({
      ...prev,
      [list]: (prev[list] as { rowId: string }[]).filter((row) => row.rowId !== rowId),
    }));
    clearList(list);
  };
  const changeEmail = (list: 'to' | 'cc', index: number, rowId: string, value: string) => {
    onChange(draftSeq, (prev) => ({
      ...prev,
      [list]: prev[list].map((row) => (row.rowId === rowId ? { ...row, value } : row)),
    }));
    errors.clear(`${CONFIG_LIST_PATHS[list]}.${index}`);
  };
  const changeRule = (
    index: number,
    rowId: string,
    patch: Partial<Pick<RuleRow, 'match' | 'pattern'>>,
  ) => {
    onChange(draftSeq, (prev) => ({
      ...prev,
      rules: prev.rules.map((row) => (row.rowId === rowId ? { ...row, ...patch } : row)),
    }));
    errors.clear(...Object.keys(patch).map((key) => `${CONFIG_LIST_PATHS.rules}.${index}.${key}`));
  };

  const handleSave = () => {
    const found = validateConfigDraft(draft);
    errors.setClientErrors(found);
    if (Object.keys(found).length === 0) {
      onSave(draftSeq);
    }
  };

  const renderRemove = (list: ListName, rowId: string, index: number) => (
    <ActionIcon
      type="button"
      variant="subtle"
      vars={REMOVE_VARS}
      size={tokens.components.input.height}
      className="vpm-touch-control"
      disabled={isLocked}
      aria-label={t(`config.${list}.remove`, { index: index + 1 })}
      // Nhấn chuột không được lấy tiêu điểm của ô đang nhập, vì nút sẽ mất cùng dòng bị xóa.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => removeRow(list, rowId)}
    >
      <IconTrash size={18} aria-hidden="true" />
    </ActionIcon>
  );

  const renderList = (list: ListName, isEmpty: boolean, rows: ReactNode, hint?: string) => {
    const listError = errors.errorOf(CONFIG_LIST_PATHS[list]);
    return (
      <Stack gap="xs" data-testid={`config-list-${list}`} style={{ minWidth: 0 }}>
        <Title order={3} size="sm">
          {t(`config.${list}.title`)}
        </Title>
        {hint !== undefined ? (
          <Text size="sm" c={tokens.colors.muted}>
            {hint}
          </Text>
        ) : null}
        {isEmpty ? (
          <Text size="sm" c={tokens.colors.muted}>
            {t(`config.${list}.empty`)}
          </Text>
        ) : (
          // Quy tắc xuống hai hàng ở điện thoại, nên các dòng phải cách xa hơn hai ô trong một dòng.
          <Stack gap={list === 'rules' ? 'lg' : 'xs'}>{rows}</Stack>
        )}
        {listError !== null ? <Input.Error role="alert">{listError}</Input.Error> : null}
        <Group>
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            disabled={isLocked}
            leftSection={<IconPlus size={16} aria-hidden="true" />}
            onClick={() => addRow(list)}
          >
            {t(`config.${list}.add`)}
          </Button>
        </Group>
      </Stack>
    );
  };

  const renderEmails = (list: 'to' | 'cc', rows: EmailRow[]) =>
    renderList(
      list,
      rows.length === 0,
      rows.map((row, index) => (
        <Group key={row.rowId} gap="xs" wrap="nowrap" align="flex-start">
          <TextInput
            aria-label={t(`config.${list}.row`, { index: index + 1 })}
            inputMode="email"
            autoComplete="off"
            value={row.value}
            disabled={isLocked}
            error={errors.errorOf(`${CONFIG_LIST_PATHS[list]}.${index}`)}
            style={{ flex: 1, minWidth: 0 }}
            classNames={{ input: 'vpm-touch-input' }}
            styles={INPUT_STYLES}
            onChange={(event) => changeEmail(list, index, row.rowId, event.currentTarget.value)}
          />
          {renderRemove(list, row.rowId, index)}
        </Group>
      )),
    );

  return (
    <Stack gap="lg">
      {conflict !== null ? (
        <ConflictAlert latest={conflict} onLoad={(latest) => onLoadLatest(draftSeq, latest)} />
      ) : null}
      {isDefault ? (
        <Text fw={600} data-testid="config-default">
          {t('config.defaultBadge')}
        </Text>
      ) : null}

      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
        {renderEmails('to', draft.to)}
        {renderEmails('cc', draft.cc)}
      </SimpleGrid>

      <Stack gap="xs">
        <Title order={3} size="sm">
          {t('config.events.title')}
        </Title>
        <SimpleGrid cols={{ base: 1, xs: 2, md: 4 }} spacing="xs">
          {BANK_NOTIFY_EVENTS.map((code) => (
            <Checkbox
              key={code}
              label={t(`config.events.${code}`)}
              checked={draft.events[code]}
              disabled={isLocked}
              styles={CHECKBOX_STYLES}
              onChange={(event) => {
                const { checked } = event.currentTarget;
                onChange(draftSeq, (prev) => ({
                  ...prev,
                  events: { ...prev.events, [code]: checked },
                }));
              }}
            />
          ))}
        </SimpleGrid>
      </Stack>

      {renderList(
        'rules',
        draft.rules.length === 0,
        draft.rules.map((row, index) => (
          <Group key={row.rowId} gap="xs" wrap="nowrap" align="flex-start">
            <Group gap="xs" align="flex-start" style={{ flex: 1, minWidth: 0 }}>
              <Select
                aria-label={t('config.rules.match', { index: index + 1 })}
                data={RULE_MATCHES.map((value) => ({
                  value,
                  label: t(`config.rules.matches.${value}`),
                }))}
                value={row.match}
                allowDeselect={false}
                disabled={isLocked}
                error={errors.errorOf(`${CONFIG_LIST_PATHS.rules}.${index}.match`)}
                style={{ flex: '1 1 160px', minWidth: 0 }}
                classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
                styles={INPUT_STYLES}
                onChange={(value) => {
                  if (value !== null) {
                    changeRule(index, row.rowId, { match: value });
                  }
                }}
              />
              <TextInput
                aria-label={t('config.rules.pattern', { index: index + 1 })}
                autoComplete="off"
                value={row.pattern}
                disabled={isLocked}
                error={errors.errorOf(`${CONFIG_LIST_PATHS.rules}.${index}.pattern`)}
                style={{ flex: '3 1 200px', minWidth: 0 }}
                classNames={{ input: 'vpm-touch-input' }}
                styles={INPUT_STYLES}
                onChange={(event) =>
                  changeRule(index, row.rowId, { pattern: event.currentTarget.value })
                }
              />
            </Group>
            {renderRemove('rules', row.rowId, index)}
          </Group>
        )),
        t('config.rules.hint'),
      )}

      {errors.general !== null ? <AdminAlert variant="danger">{errors.general}</AdminAlert> : null}
      <Group gap="sm" wrap="wrap">
        <Button
          type="button"
          className="vpm-touch-control"
          disabled={!canSave}
          loading={isSaving}
          onClick={handleSave}
        >
          {t(`config.${isSaving ? 'saving' : 'save'}`)}
        </Button>
        <Button
          type="button"
          variant="default"
          className="vpm-touch-control"
          disabled={!canDiscard}
          onClick={() => onDiscard(draftSeq)}
        >
          {t('config.discard')}
        </Button>
      </Group>
    </Stack>
  );
}
